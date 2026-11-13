import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { encodeRealtimeFrame, SourceKind } from '../audio/wire-protocol.js';
import type { AudioSource, CaptureCommand, CaptureFrame, CaptureReady, SessionStatus, TranslationSegment, TranslationSession, TranslationSnapshot, TranslationStartOptions } from './contracts.js';
import { SocketTransport, TranslationConnectionError, type TranslationTransport } from './transport.js';
import { monotonicNow, NativeSystemCapture, type SystemCapture } from './native-capture.js';
import { TimedPcmAccumulator } from './pcm-timeline.js';
import { captureCapabilities } from './capture-capabilities.js';

type WireMessage = Record<string, unknown>;
interface Waiter { type: string; commandId?: string; resolve: (message: WireMessage) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }
const TERMINAL = new Set<SessionStatus>(['idle', 'completed', 'partial', 'failed', 'interrupted']);
const MAX_VISIBLE_SEGMENTS = 2000;

export function emptySnapshot(platform = process.platform): TranslationSnapshot {
  return { version: 0, session: null, session_id: null, status: 'idle', connection: 'closed', segments: [], last_event_seq: 0, connection_epoch: 0, levels: { mic: 0, system: 0 }, error: null, dropped_frames: 0, gaps: [], platform, elapsed_ms: 0, pending_count: 0 };
}

export function applySegmentEvent(segments: TranslationSegment[], message: WireMessage): TranslationSegment[] {
  const complete = message.segment as TranslationSegment | undefined;
  const id = complete?.segment_id ?? message.segment_id;
  if (typeof id !== 'string') return segments;
  const index = segments.findIndex(segment => segment.segment_id === id);
  const previous = index < 0 ? undefined : segments[index];
  let next: TranslationSegment;
  if (complete) {
    if (previous && (complete.source_revision < previous.source_revision || (complete.source_revision === previous.source_revision && complete.translation_revision < previous.translation_revision))) return segments;
    next = { ...complete };
  } else {
    if (!previous || message.type !== 'translation.delta' || previous.asr_state !== 'final' || previous.translation_state !== 'streaming') return segments;
    if (message.source_revision !== previous.source_revision || message.translation_revision !== previous.translation_revision || message.request_id !== previous.request_id || typeof message.delta !== 'string') return segments;
    next = { ...previous, translation_text: previous.translation_text + message.delta };
  }
  const updated = [...segments];
  if (index < 0) updated.push(next); else updated[index] = next;
  updated.sort((a, b) => a.start_ms - b.start_ms || a.source.localeCompare(b.source) || a.segment_seq - b.segment_seq);
  return updated.slice(-MAX_VISIBLE_SEGMENTS);
}

/** One transport and one capture owner for all renderer windows. Never exposes credentials in snapshots. */
export class TranslationSessionManager extends EventEmitter {
  private snapshot: TranslationSnapshot;
  private options: TranslationStartOptions | null = null;
  private readonly transport: TranslationTransport;
  private readonly system: SystemCapture;
  private readonly now: () => number;
  private readonly waitTimeout: number;
  private readonly capturePrepareTimeout: number;
  private waiters = new Set<Waiter>();
  private captureWaiters = new Map<string, { action: CaptureCommand['action']; resolve: () => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  private serialized: Promise<unknown> = Promise.resolve();
  private clockOrigin = 0;
  private captureEpoch = 0;
  private runGeneration = 0;
  private acceptingFrames = false;
  private hostPrepared = false;
  private hostAvailable = true;
  private intent: 'live' | 'paused' | 'stopped' = 'stopped';
  private tracks = new Map<AudioSource, { accumulator: TimedPcmAccumulator; sequence: number; lastOffsetUs: number }>();
  private publishTimer: ReturnType<typeof setTimeout> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private clockTimer: ReturnType<typeof setInterval> | null = null;
  private retries = 0;
  private chunkIndices = new Map<string, number>();
  private lastFrameAt: Record<AudioSource, number> = { mic: 0, system: 0 };

  constructor(dependencies: { transport?: TranslationTransport; system?: SystemCapture; now?: () => number; platform?: NodeJS.Platform; waitTimeout?: number; capturePrepareTimeout?: number } = {}) {
    super();
    this.transport = dependencies.transport ?? new SocketTransport();
    this.system = dependencies.system ?? new NativeSystemCapture();
    this.now = dependencies.now ?? monotonicNow;
    this.waitTimeout = dependencies.waitTimeout ?? 15000;
    // Initial OS permission may take over a minute; transport/flush timeouts
    // must not prematurely cancel the independent, user-cancellable preparation.
    this.capturePrepareTimeout = dependencies.capturePrepareTimeout ?? 90_000;
    this.snapshot = emptySnapshot(dependencies.platform);
    this.transport.on('message', (message: WireMessage) => this.onMessage(message));
    this.transport.on('closed', () => this.onDisconnected());
  }

  getSnapshot(): TranslationSnapshot {
    const snapshot = structuredClone(this.snapshot);
    for (const source of ['mic', 'system'] as const) if (this.now() - this.lastFrameAt[source] > 500) snapshot.levels[source] = 0;
    return snapshot;
  }
  isActive(): boolean { return !TERMINAL.has(this.snapshot.status); }
  hasUnsavedTranscript(): boolean { return ['partial', 'interrupted', 'failed'].includes(this.snapshot.status) && !!this.snapshot.error && this.snapshot.segments.length > 0; }
  captureHostReady(): void { this.hostAvailable = true; }
  async captureHostLost(): Promise<TranslationSnapshot> {
    this.hostAvailable = false;
    if (this.snapshot.status === 'preparing') {
      const snapshot = await this.cancelStart();
      this.reportIssue('采集窗口已重新加载，准备已取消，请重新开始');
      return snapshot;
    }
    for (const waiter of this.captureWaiters.values()) {
      clearTimeout(waiter.timer);
      // Losing the host has already stopped its streams. Let a pending pause/stop
      // proceed with server draining instead of closing the socket prematurely.
      if (waiter.action === 'stop') waiter.resolve(); else waiter.reject(new Error('采集窗口已关闭或重新加载'));
    }
    this.captureWaiters.clear();
    try { this.system.stop(); } catch { /* PCM dispatch is disabled below even if a native device was removed. */ }
    for (const track of this.tracks.values()) track.accumulator.flush();
    this.acceptingFrames = false;
    this.hostPrepared = false;
    this.captureEpoch += 1;
    this.snapshot.levels = { mic: 0, system: 0 };
    if (!this.isActive()) return this.getSnapshot();
    return this.stop();
  }
  reportIssue(message: string): void { this.snapshot.error = message.slice(0, 500); this.publish(true); }
  captureFailed(failure: { source: AudioSource; error: string; epoch: number }): void {
    if (failure.epoch !== this.captureEpoch || !this.acceptingFrames) return;
    this.reportIssue(`${failure.source === 'mic' ? '麦克风' : '系统音频'}：${failure.error}`);
    void this.pause().catch(() => {});
  }

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const pending = this.serialized.then(work, work);
    this.serialized = pending.catch(() => {});
    return pending;
  }

  start(options: TranslationStartOptions): Promise<TranslationSnapshot> {
    return this.enqueue(async () => {
      if (this.isActive()) throw new Error('请先结束当前翻译会话');
      if (this.hasUnsavedTranscript()) throw new Error('UNSAVED_TRANSCRIPT: 当前字幕保存尚未确认，请先导出文本，或明确放弃后开始新会话');
      this.validateOptions(options);
      const generation = ++this.runGeneration;
      this.options = { ...options, tracks: options.tracks.map(track => ({ ...track })) };
      const version = this.snapshot.version;
      this.snapshot = { ...emptySnapshot(this.snapshot.platform as NodeJS.Platform), version, session_id: options.session_id, status: 'preparing', connection: 'connecting' };
      this.intent = 'live';
      this.retries = 0;
      this.clockOrigin = this.now();
      this.chunkIndices.clear();
      this.lastFrameAt = { mic: 0, system: 0 };
      this.tracks.clear();
      for (const track of options.tracks) {
        this.tracks.set(track.source, { sequence: 0, lastOffsetUs: -1, accumulator: new TimedPcmAccumulator((frame, offset) => this.sendPcm(track.source, frame, offset)) });
      }
      this.publish(true);
      try {
        await this.prepareCapture();
        this.assertGeneration(generation);
        await this.connect(false, generation);
        this.assertGeneration(generation);
        await this.startCapture();
        this.assertGeneration(generation);
        this.snapshot.status = 'live';
        this.startClock();
        this.publish(true);
        return this.getSnapshot();
      } catch (error) {
        if (generation !== this.runGeneration) throw new Error('准备已取消');
        await this.stopCapture().catch(() => {});
        this.intent = 'stopped';
        // A failed device must not leave a successfully opened remote session running.
        if (this.snapshot.connection === 'ready') {
          await this.command('session.stop', 'session.completed', Math.min(this.waitTimeout, 5000)).catch(() => {});
        }
        this.closeConnection();
        this.snapshot.status = 'failed';
        this.snapshot.error = this.errorText(error);
        this.publish(true);
        throw new Error(this.snapshot.error);
      }
    });
  }

  /** Cancellation bypasses the command queue: a pending OS permission prompt cannot hold it hostage. */
  async cancelStart(): Promise<TranslationSnapshot> {
    if (this.snapshot.status !== 'preparing') return this.getSnapshot();
    this.runGeneration += 1;
    this.intent = 'stopped';
    this.acceptingFrames = false;
    this.hostPrepared = false;
    this.captureEpoch += 1;
    this.system.stop();
    for (const waiter of this.captureWaiters.values()) { clearTimeout(waiter.timer); waiter.reject(new Error('准备已取消')); }
    this.captureWaiters.clear();
    if (this.options) {
      // Host Stop invalidates a pending getUserMedia/getDisplayMedia request synchronously.
      // Its eventual stream is closed by the host's command-generation check.
      const command: CaptureCommand = { command_id: randomUUID(), action: 'stop', tracks: this.options.tracks, epoch: this.captureEpoch };
      this.emit('capture-command', command);
    }
    if (this.snapshot.session) {
      try { this.transport.send({ type: 'session.stop', session_id: this.snapshot.session_id, command_id: randomUUID() }); } catch { /* Disconnect lease cleanup remains the server fallback. */ }
    }
    this.closeConnection();
    this.snapshot.status = 'idle';
    this.snapshot.error = null;
    this.snapshot.levels = { mic: 0, system: 0 };
    this.publish(true);
    return this.getSnapshot();
  }

  private assertGeneration(generation: number): void {
    if (generation !== this.runGeneration) throw new Error('准备已取消');
  }

  pause(): Promise<TranslationSnapshot> {
    return this.enqueue(async () => {
      if (this.snapshot.status === 'paused') return this.getSnapshot();
      if (this.snapshot.status !== 'live') throw new Error('当前状态无法暂停');
      this.intent = 'paused';
      this.snapshot.status = 'pausing';
      this.publish(true);
      try {
        await this.stopCapture();
        await this.command('session.pause', 'session.paused', 35000);
        this.snapshot.status = 'paused';
        this.openGap('paused');
        this.publish(true);
        return this.getSnapshot();
      } catch (error) { this.failInterrupted(error); throw error; }
    });
  }

  refreshAuth(token: string): void {
    if (typeof token !== 'string' || !token || token.length > 8192) throw new Error('登录凭据无效');
    if (this.options) this.options = { ...this.options, token };
  }

  resume(): Promise<TranslationSnapshot> {
    return this.enqueue(async () => {
      if (this.snapshot.status === 'live') return this.getSnapshot();
      if (this.snapshot.status !== 'paused') throw new Error('当前状态无法恢复');
      const generation = this.runGeneration;
      this.intent = 'live';
      this.clearReconnectTimer();
      this.snapshot.status = 'resuming';
      this.publish(true);
      try {
        await this.prepareCapture();
        this.assertGeneration(generation);
        if (this.snapshot.connection !== 'ready') await this.connect(true);
        else await this.command('session.resume', 'session.resumed');
        this.assertGeneration(generation);
        await this.startCapture();
        this.assertGeneration(generation);
        this.closeGap();
        this.snapshot.status = 'live';
        this.publish(true);
        return this.getSnapshot();
      } catch (error) {
        if (generation !== this.runGeneration) throw new Error('恢复已取消');
        this.failInterrupted(error); throw error;
      }
    });
  }

  stop(): Promise<TranslationSnapshot> {
    if (this.snapshot.status === 'preparing') return this.cancelStart();
    this.intent = 'stopped';
    if (['resuming', 'reconnecting'].includes(this.snapshot.status) || (this.snapshot.status === 'paused' && this.snapshot.connection !== 'ready')) {
      this.runGeneration += 1;
      this.acceptingFrames = false;
      this.hostPrepared = false;
      this.captureEpoch += 1;
      try { this.system.stop(); } catch { /* Keep rejecting frames if a device disappeared. */ }
      for (const waiter of this.captureWaiters.values()) { clearTimeout(waiter.timer); waiter.reject(new Error('恢复已取消')); }
      this.captureWaiters.clear();
      this.rejectWaiters('恢复已取消');
      if (this.options && this.hostAvailable) this.emit('capture-command', { command_id: randomUUID(), action: 'stop', tracks: this.options.tracks, epoch: this.captureEpoch } satisfies CaptureCommand);
      if (this.snapshot.connection !== 'ready') this.closeConnection();
      this.snapshot.status = 'draining';
      this.publish(true);
    }
    if (this.retryTimer) { clearTimeout(this.retryTimer); this.retryTimer = null; }
    return this.enqueue(async () => {
      if (!this.isActive()) return this.getSnapshot();
      this.snapshot.status = 'draining';
      this.publish(true);
      try {
        await this.stopCapture();
        if (this.snapshot.connection !== 'ready') throw new Error('连接已中断，已收到的字幕仍保留；请在翻译记录检查保存状态');
        const result = await this.command('session.stop', 'session.completed', 35000);
        const session = result.session as TranslationSession | undefined;
        this.snapshot.status = result.status === 'partial' || session?.status === 'partial' ? 'partial' : 'completed';
      } catch (error) {
        this.snapshot.status = 'partial';
        this.snapshot.error = this.errorText(error);
      } finally {
        this.closeGap();
        this.closeConnection();
        this.publish(true);
      }
      return this.getSnapshot();
    });
  }

  async logout(options: { discardUnsaved?: boolean } = {}): Promise<void> {
    await this.stop();
    if (!options.discardUnsaved && this.hasUnsavedTranscript()) {
      throw new Error('UNSAVED_TRANSCRIPT: 部分字幕保存尚未确认，请先导出当前文本，或明确选择放弃后退出账号');
    }
    this.options = null;
    this.tracks.clear();
    this.chunkIndices.clear();
    this.snapshot = { ...emptySnapshot(this.snapshot.platform as NodeJS.Platform), version: this.snapshot.version };
    this.publish(true);
  }

  captureReady(result: CaptureReady): void {
    const pending = this.captureWaiters.get(result.command_id);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.captureWaiters.delete(result.command_id);
    if (result.ok) pending.resolve(); else pending.reject(new Error(result.error?.slice(0, 500) || '音频设备不可用'));
  }

  pushFrame(frame: CaptureFrame): void {
    if (!this.acceptingFrames || frame.epoch !== this.captureEpoch || !this.tracks.has(frame.source)) return;
    if (!(frame.data instanceof Uint8Array) || frame.data.length > 32000 || frame.data.length % 2 || !Number.isFinite(frame.captured_at_ms)) return;
    if (Math.abs(this.now() - frame.captured_at_ms) > 10000) { this.noteDrop(); return; }
    const bytes = Buffer.from(frame.data);
    this.lastFrameAt[frame.source] = frame.captured_at_ms;
    let squared = 0;
    for (let i = 0; i < bytes.length; i += 2) squared += (bytes.readInt16LE(i) / 32768) ** 2;
    this.snapshot.levels[frame.source] = bytes.length ? Math.min(1, Math.sqrt(squared / (bytes.length / 2))) : 0;
    this.tracks.get(frame.source)?.accumulator.push(bytes, Math.max(0, (frame.captured_at_ms - this.clockOrigin) * 1000));
    this.publish();
  }

  private validateOptions(options: TranslationStartOptions): void {
    if (!options || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(options.session_id)) throw new Error('会话 ID 无效');
    if (typeof options.stream_url !== 'string' || typeof options.token !== 'string') throw new Error('翻译连接配置无效');
    if (!Array.isArray(options.tracks) || options.tracks.length < 1 || options.tracks.length > 2 || new Set(options.tracks.map(track => track.source)).size !== options.tracks.length) throw new Error('请选择有效音轨');
    for (const track of options.tracks) {
      if (!['mic', 'system'].includes(track.source) || !['zh', 'en', 'ja', 'ko', 'fr', 'de', 'es'].includes(track.source_language) || !['zh', 'en', 'ja', 'ko', 'fr', 'de', 'es'].includes(track.target_language) || track.source_language === track.target_language) throw new Error('翻译语言方向无效');
    }
    if (this.snapshot.platform === 'linux' && options.tracks.some(track => track.source === 'system')) throw new Error('当前平台尚未支持系统音频，请选择麦克风');
  }

  private async connect(resume: boolean, generation = this.runGeneration): Promise<void> {
    if (!this.options) throw new Error('没有活动会话');
    this.snapshot.connection = 'connecting';
    await this.transport.connect(this.options.stream_url, this.options.token);
    this.assertGeneration(generation);
    const ready = this.waitFor('ready');
    this.transport.send({ type: 'client.hello', protocol: 'translation.v1' });
    await ready;
    this.assertGeneration(generation);
    await this.command(resume ? 'session.resume' : 'session.start', resume ? 'session.resumed' : 'session.started');
    this.assertGeneration(generation);
    if (!resume) this.clockOrigin = this.now();
    this.snapshot.connection = 'ready';
  }

  private async command(type: string, expected: string, timeout = this.waitTimeout): Promise<WireMessage> {
    const command_id = randomUUID();
    const pending = this.waitFor(expected, command_id, timeout);
    try { this.transport.send({ type, session_id: this.snapshot.session_id, command_id }); }
    catch (error) { this.rejectWaiters(this.errorText(error)); }
    return pending;
  }

  private waitFor(type: string, commandId?: string, timeout = this.waitTimeout): Promise<WireMessage> {
    return new Promise((resolve, reject) => {
      const waiter: Waiter = { type, commandId, resolve, reject, timer: setTimeout(() => { this.waiters.delete(waiter); reject(new Error('服务响应超时，请检查连接及翻译记录')); }, timeout) };
      this.waiters.add(waiter);
    });
  }

  private onMessage(message: WireMessage): void {
    if (typeof message.type !== 'string') return;
    if (message.session_id && message.session_id !== this.snapshot.session_id) return;
    const epoch = typeof message.connection_epoch === 'number' ? message.connection_epoch : this.snapshot.connection_epoch;
    if (epoch < this.snapshot.connection_epoch) return;
    if (epoch > this.snapshot.connection_epoch) { this.snapshot.connection_epoch = epoch; this.snapshot.last_event_seq = 0; this.chunkIndices.clear(); }
    if (typeof message.event_seq === 'number') {
      if (message.event_seq < this.snapshot.last_event_seq || (message.event_seq === this.snapshot.last_event_seq && message.type !== 'session.snapshot')) return;
      this.snapshot.last_event_seq = message.event_seq;
    }
    if (message.session && typeof message.session === 'object') this.snapshot.session = message.session as TranslationSession;
    if (message.type === 'session.snapshot' && Array.isArray(message.segments)) {
      this.snapshot.segments = (message.segments as TranslationSegment[]).filter(segment => segment.session_id === this.snapshot.session_id).slice(-MAX_VISIBLE_SEGMENTS);
    } else if (message.type.startsWith('transcript.') || message.type.startsWith('translation.') || message.type === 'segment.error') {
      if (message.type === 'translation.delta') {
        const key = `${String(message.segment_id)}:${String(message.request_id)}`;
        const index = Number(message.chunk_index);
        if (!Number.isInteger(index) || index <= (this.chunkIndices.get(key) ?? -1)) return;
        this.chunkIndices.set(key, index);
      }
      this.snapshot.segments = applySegmentEvent(this.snapshot.segments, message);
    } else if (message.type === 'session.error' || message.type === 'error') {
      this.snapshot.error = String(message.message ?? message.error ?? '翻译服务返回错误').slice(0, 500);
      this.rejectWaiters(this.snapshot.error);
    }
    for (const waiter of this.waiters) {
      if (message.type === waiter.type && (!message.command_id || !waiter.commandId || message.command_id === waiter.commandId)) {
        clearTimeout(waiter.timer); this.waiters.delete(waiter); waiter.resolve(message);
      }
    }
    if (message.type === 'session.completed') {
      this.intent = 'stopped';
      this.snapshot.status = this.snapshot.session?.status === 'partial' ? 'partial' : this.snapshot.session?.status === 'interrupted' ? 'interrupted' : 'completed';
      // Also handle server-enforced limits/completion when no Stop command is in flight.
      if (this.acceptingFrames || this.hostPrepared) void this.enqueue(async () => { await this.stopCapture().catch(() => {}); this.closeConnection(); this.publish(true); });
      else this.closeConnection();
    } else if (message.type === 'session.paused' && this.snapshot.status === 'live') {
      this.intent = 'paused';
      this.snapshot.status = 'paused';
      void this.enqueue(async () => { await this.stopCapture().catch(() => {}); this.openGap('paused'); this.publish(true); });
    } else if (message.type === 'session.draining' && this.snapshot.status !== 'draining') {
      this.intent = 'stopped';
      this.snapshot.status = 'draining';
      void this.enqueue(async () => { await this.stopCapture().catch(() => {}); this.publish(true); });
    }
    this.snapshot.pending_count = this.snapshot.segments.filter(segment => segment.asr_state === 'final' && ['pending', 'streaming'].includes(segment.translation_state)).length;
    this.publish();
  }

  private hostCommand(action: CaptureCommand['action']): Promise<void> {
    if (!this.options) return Promise.resolve();
    if (!this.hostAvailable) return action === 'stop' ? Promise.resolve() : Promise.reject(new Error('音频采集窗口尚未就绪，请重新打开工作台'));
    const { system_picker_available, system_audio_available, system_audio_backend } = captureCapabilities(this.snapshot.platform as NodeJS.Platform);
    const command: CaptureCommand = { command_id: randomUUID(), action, tracks: this.options.tracks, mic_device_id: this.options.mic_device_id, system_device_id: this.options.system_device_id, epoch: this.captureEpoch, system_picker_available, system_audio_available, system_audio_backend };
    return new Promise((resolve, reject) => {
      const preparing = action === 'prepare';
      const timer = setTimeout(() => {
        this.captureWaiters.delete(command.command_id);
        reject(new Error(preparing ? 'CAPTURE_PERMISSION_TIMEOUT: 等待音频授权或设备就绪超时，请检查系统授权提示或音频设备后重试' : '音频采集窗口未响应，请重新打开主窗口'));
      }, preparing ? this.capturePrepareTimeout : this.waitTimeout);
      this.captureWaiters.set(command.command_id, { action, resolve, reject, timer });
      this.emit('capture-command', command);
    });
  }

  private async prepareCapture(): Promise<void> {
    this.hostPrepared = true;
    await this.hostCommand('prepare');
    if (this.snapshot.platform === 'win32' && this.tracks.has('system')) this.system.prepare?.();
  }

  private async startCapture(): Promise<void> {
    this.captureEpoch += 1;
    this.acceptingFrames = true;
    await this.hostCommand('start');
    if (this.snapshot.platform === 'win32' && this.tracks.has('system')) {
      this.system.start((data, captured_at_ms) => this.pushFrame({ source: 'system', data, captured_at_ms, epoch: this.captureEpoch }), error => {
        this.snapshot.error = error.message;
        void this.pause().catch(() => {});
      });
    }
  }

  private async stopCapture(): Promise<void> {
    this.system.stop();
    if (this.acceptingFrames || this.hostPrepared) {
      try { await this.hostCommand('stop'); }
      finally {
        for (const track of this.tracks.values()) track.accumulator.flush();
        this.acceptingFrames = false;
        this.hostPrepared = false;
        this.captureEpoch += 1;
      }
    }
    this.snapshot.levels = { mic: 0, system: 0 };
  }

  private sendPcm(source: AudioSource, bytes: Buffer, offsetUs: number): void {
    const track = this.tracks.get(source);
    if (!track || !this.snapshot.session_id || !this.acceptingFrames) return;
    const offset = Math.max(offsetUs, track.lastOffsetUs + 1);
    track.lastOffsetUs = offset;
    const frame = Buffer.from(encodeRealtimeFrame(this.snapshot.session_id, source === 'mic' ? SourceKind.MIC : SourceKind.SYSTEM, track.sequence++, offset, bytes));
    if (this.snapshot.connection !== 'ready' || !this.transport.sendAudio(frame)) this.noteDrop();
    else if (this.snapshot.gaps.at(-1)?.reason === 'backpressure') this.closeGap();
  }

  private noteDrop(): void {
    this.snapshot.dropped_frames += 1;
    this.snapshot.error = '网络发送积压，部分实时音频未发送；字幕记录可能存在缺口';
    this.openGap('backpressure');
    this.publish();
  }

  private onDisconnected(): void {
    this.rejectWaiters('翻译连接已中断');
    if (TERMINAL.has(this.snapshot.status) || this.intent === 'stopped') { this.snapshot.connection = 'closed'; this.publish(true); return; }
    this.snapshot.connection = 'reconnecting';
    this.snapshot.status = this.intent === 'paused' ? 'paused' : 'reconnecting';
    this.snapshot.error = '连接中断，正在恢复已保存字幕；断开期间的音频不会补录';
    this.openGap('network');
    this.publish(true);
    void this.enqueue(async () => { await this.stopCapture().catch(() => {}); this.scheduleReconnect(); });
  }

  private scheduleReconnect(): void {
    if (this.intent === 'stopped' || this.retryTimer) return;
    if (this.retries >= 5) { this.failInterrupted(new Error('连接恢复失败，已保存记录可在历史中查看，请重新开始会话')); return; }
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.enqueue(async () => {
        if (this.intent === 'stopped') return;
        if (this.snapshot.connection === 'ready' && ['live', 'paused'].includes(this.snapshot.status)) return;
        const generation = this.runGeneration;
        this.retries += 1;
        try {
          if (this.intent === 'live') await this.prepareCapture();
          this.assertGeneration(generation);
          await this.connect(true);
          this.assertGeneration(generation);
          if (this.intent === 'live') { await this.startCapture(); this.snapshot.status = 'live'; this.closeGap(); }
          else { await this.command('session.pause', 'session.paused'); this.snapshot.status = 'paused'; }
          this.retries = 0;
          this.snapshot.error = null;
          this.publish(true);
        } catch (error) {
          if (generation !== this.runGeneration) return;
          await this.stopCapture().catch(() => {});
          if (error instanceof TranslationConnectionError && !error.retryable) { this.failInterrupted(error); return; }
          this.transport.close(); this.snapshot.connection = 'reconnecting'; this.scheduleReconnect();
        }
      });
    }, Math.min(500 * 2 ** this.retries, 8000));
  }

  private failInterrupted(error: unknown): void {
    this.intent = 'stopped';
    this.snapshot.status = 'interrupted';
    this.snapshot.error = this.errorText(error);
    this.acceptingFrames = false;
    this.system.stop();
    void this.hostCommand('stop').catch(() => {});
    this.closeConnection();
    this.publish(true);
  }

  private startClock(): void {
    if (this.clockTimer) clearInterval(this.clockTimer);
    this.clockTimer = setInterval(() => { this.snapshot.elapsed_ms = Math.max(0, this.now() - this.clockOrigin); this.publish(); }, 1000);
  }
  private openGap(reason: string): void {
    const last = this.snapshot.gaps.at(-1);
    if (last?.end_ms === null) return;
    this.snapshot.gaps.push({ start_ms: Math.max(0, this.now() - this.clockOrigin), end_ms: null, reason });
  }
  private closeGap(): void { const last = this.snapshot.gaps.at(-1); if (last?.end_ms === null) last.end_ms = Math.max(last.start_ms, this.now() - this.clockOrigin); }
  private closeConnection(): void {
    this.transport.close();
    this.rejectWaiters('连接已关闭');
    if (this.clockTimer) { clearInterval(this.clockTimer); this.clockTimer = null; }
    this.clearReconnectTimer();
    this.snapshot.connection = 'closed';
  }
  private clearReconnectTimer(): void { if (this.retryTimer) { clearTimeout(this.retryTimer); this.retryTimer = null; } }
  private rejectWaiters(message: string): void { for (const waiter of this.waiters) { clearTimeout(waiter.timer); waiter.reject(new Error(message)); } this.waiters.clear(); }
  private errorText(error: unknown): string { return error instanceof Error ? error.message : '翻译会话发生错误'; }
  private publish(immediate = false): void {
    if (immediate && this.publishTimer) { clearTimeout(this.publishTimer); this.publishTimer = null; }
    if (this.publishTimer) return;
    const emit = () => { this.publishTimer = null; this.snapshot.version += 1; this.emit('snapshot', this.getSnapshot()); };
    if (immediate) emit(); else this.publishTimer = setTimeout(emit, 50);
  }
}

export const translationSession = new TranslationSessionManager();
