import { EventEmitter } from 'node:events';
import { createServer } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocketServer } from 'ws';
import { applySegmentEvent, TranslationSessionManager } from './session-manager.js';
import { decodeMessage, SocketTransport, type TranslationTransport } from './transport.js';
import { TimedPcmAccumulator } from './pcm-timeline.js';
import type { CaptureCommand, TranslationSegment, TranslationSession } from './contracts.js';

const id = 'd0c95ed0-b439-4eae-a8fc-b601c32c4ab8';
const session: TranslationSession = { session_id: id, title: '测试会话', status: 'live', tracks: [{ source: 'mic', source_language: 'en', target_language: 'zh' }], created_at: new Date().toISOString(), started_at: new Date().toISOString(), ended_at: null, duration_ms: 0, segment_count: 0, error_count: 0, srt_ready: false };
const segment: TranslationSegment = { session_id: id, segment_id: 'one', source: 'mic', segment_seq: 0, start_ms: 0, end_ms: 500, time_precision: 'estimated', source_language: 'en', target_language: 'zh', source_text: 'Hello', source_revision: 1, translation_text: '', translation_revision: 1, request_id: 'first', asr_state: 'final', translation_state: 'streaming', can_retry: false };
class FakeTransport extends EventEmitter implements TranslationTransport {
  messages: string[] = []; frames: Buffer[] = []; closed = false; allowAudio = true; eventSeq = 0; connectionEpoch = 0;
  async connect() { this.closed = false; this.connectionEpoch++; }
  server(type: string, payload: object = {}) { this.emit('message', { type, session_id: id, event_seq: ++this.eventSeq, connection_epoch: this.connectionEpoch, ...payload }); }
  send(message: { type?: string; command_id?: string }) {
    this.messages.push(String(message.type));
    queueMicrotask(() => {
      if (message.type === 'client.hello') this.emit('message', { type: 'ready' });
      if (message.type === 'session.start' || message.type === 'session.resume') {
        this.server(message.type === 'session.start' ? 'session.started' : 'session.resumed', { session, command_id: message.command_id });
        this.server('session.snapshot', { session, segments: [] });
      }
      if (message.type === 'session.pause') this.server('session.paused', { session: { ...session, status: 'paused' }, command_id: message.command_id });
      if (message.type === 'session.stop') {
        this.server('transcript.final', { segment });
        this.server('translation.final', { segment: { ...segment, translation_text: '你好', translation_state: 'done' } });
        this.server('session.completed', { session: { ...session, status: 'completed' }, command_id: message.command_id });
      }
    });
  }
  sendAudio(frame: Buffer) { if (this.allowAudio) this.frames.push(frame); return this.allowAudio; }
  close() { this.closed = true; }
}
const managers: TranslationSessionManager[] = [];
afterEach(async () => { for (const manager of managers.splice(0)) await manager.logout({ discardUnsaved: true }); });
function setup() {
  const transport = new FakeTransport(); let now = 100000; let epoch = 0;
  const captureCommands: string[] = [];
  const manager = new TranslationSessionManager({ transport, system: { start() {}, stop() {} }, now: () => now, platform: 'darwin', waitTimeout: 500 });
  manager.on('capture-command', (command: CaptureCommand) => { captureCommands.push(command.action); epoch = command.epoch; queueMicrotask(() => manager.captureReady({ command_id: command.command_id, ok: true })); });
  managers.push(manager);
  return { manager, transport, captureCommands, advance(ms: number) { now += ms; }, frame(data = new Uint8Array(1280), source: 'mic' | 'system' = 'mic') { manager.pushFrame({ source, data, epoch, captured_at_ms: now }); } };
}
const start = (manager: TranslationSessionManager) => manager.start({ session_id: id, token: 'test-only-token', stream_url: 'ws://localhost/api/ws/translation/stream', tracks: session.tracks });

describe('translation capture lifecycle', () => {
  it('handshakes before uploading, drains final text and never exposes credentials', async () => {
    const { manager, transport, frame } = setup(); frame(); expect(transport.frames).toHaveLength(0);
    await start(manager); frame();
    expect(transport.messages.slice(0, 2)).toEqual(['client.hello', 'session.start']);
    expect(transport.frames).toHaveLength(1);
    const ended = await manager.stop();
    expect(ended.status).toBe('completed'); expect(ended.segments[0]?.translation_text).toBe('你好');
    expect(transport.closed).toBe(true); expect(JSON.stringify(ended)).not.toContain('test-only-token');
  });
  it('flushes a partial frame on pause and retains real time across resume', async () => {
    const { manager, transport, frame, advance } = setup(); await start(manager);
    advance(200); frame(new Uint8Array(640)); expect(transport.frames).toHaveLength(0);
    await manager.pause(); expect(transport.frames).toHaveLength(1);
    const firstOffset = Number(transport.frames[0]!.readBigUInt64BE(32));
    advance(5000); frame(); expect(transport.frames).toHaveLength(1);
    await manager.resume(); frame();
    expect(Number(transport.frames[1]!.readBigUInt64BE(32)) - firstOffset).toBeGreaterThanOrEqual(5_000_000);
    expect(manager.getSnapshot().gaps[0]?.end_ms).toBe(5200);
  });
  it('keeps dual-track packet sequences independent on one shared timeline across pause', async () => {
    const { manager, transport, frame, advance } = setup();
    await manager.start({ session_id: id, token: 'test-only-token', stream_url: 'ws://localhost/api/ws/translation/stream', tracks: [session.tracks[0]!, { source: 'system', source_language: 'zh', target_language: 'en' }] });
    advance(250); frame(new Uint8Array(640), 'mic'); frame(new Uint8Array(640), 'system');
    await manager.pause();
    expect(transport.frames.map(packet => packet[6])).toEqual([1, 2]);
    expect(transport.frames.map(packet => Number(packet.readBigUInt64BE(24)))).toEqual([0, 0]);
    expect(transport.frames.map(packet => Number(packet.readBigUInt64BE(32)))).toEqual([250000, 250000]);
    advance(5000); await manager.resume(); frame(new Uint8Array(1280), 'system'); frame(new Uint8Array(1280), 'mic');
    expect(transport.frames.slice(2).map(packet => packet[6])).toEqual([2, 1]);
    expect(transport.frames.slice(2).map(packet => Number(packet.readBigUInt64BE(24)))).toEqual([1, 1]);
    expect(transport.frames.slice(2).map(packet => Number(packet.readBigUInt64BE(32)))).toEqual([5250000, 5250000]);
    transport.server('translation.final', { segment: { ...segment, segment_id: 'system-first', source: 'system', start_ms: 230, source_language: 'zh', target_language: 'en', translation_text: 'Hello', translation_state: 'done' } });
    transport.server('translation.final', { segment: { ...segment, start_ms: 250, translation_text: '你好', translation_state: 'done' } });
    expect(manager.getSnapshot().segments.map(value => [value.source, value.translation_text])).toEqual([['system', 'Hello'], ['mic', '你好']]);
  });
  it('records transport drops and closes the gap when sending resumes', async () => {
    const { manager, transport, frame } = setup(); await start(manager);
    transport.allowAudio = false; frame();
    expect(manager.getSnapshot().dropped_frames).toBe(1); expect(manager.getSnapshot().gaps[0]?.reason).toBe('backpressure');
    transport.allowAudio = true; frame(); expect(manager.getSnapshot().gaps[0]?.end_ms).not.toBeNull();
  });
  it('does not leave the input meter lit when an audio source stops providing packets', async () => {
    const { manager, frame, advance } = setup(); await start(manager);
    const pcm = Buffer.alloc(1280); for (let index = 0; index < pcm.length; index += 2) pcm.writeInt16LE(16000, index);
    frame(pcm); expect(manager.getSnapshot().levels.mic).toBeGreaterThan(0.4);
    advance(1000); expect(manager.getSnapshot().levels.mic).toBe(0);
  });
  it('rejects duplicate chunks and late deltas from older attempts', async () => {
    const { manager, transport } = setup(); await start(manager);
    transport.server('translation.started', { segment });
    transport.server('translation.delta', { segment_id: 'one', source_revision: 1, translation_revision: 1, request_id: 'first', chunk_index: 0, delta: '你' });
    transport.server('translation.delta', { segment_id: 'one', source_revision: 1, translation_revision: 1, request_id: 'first', chunk_index: 0, delta: '重复' });
    expect(manager.getSnapshot().segments[0]?.translation_text).toBe('你');
    transport.server('translation.started', { segment: { ...segment, request_id: 'second', translation_revision: 2 } });
    transport.server('translation.delta', { segment_id: 'one', source_revision: 1, translation_revision: 1, request_id: 'first', chunk_index: 1, delta: '迟到' });
    expect(manager.getSnapshot().segments[0]?.translation_text).toBe('');
  });
  it('rejects unsupported Linux system capture before opening a socket', async () => {
    const transport = new FakeTransport(); const manager = new TranslationSessionManager({ transport, platform: 'linux' });
    await expect(manager.start({ session_id: id, token: 'test-token', stream_url: 'ws://localhost', tracks: [{ source: 'system', source_language: 'en', target_language: 'zh' }] })).rejects.toThrow('当前平台');
    expect(transport.connectionEpoch).toBe(0);
  });
  it('does not open a remote stream when device preparation is denied', async () => {
    const transport = new FakeTransport();
    const manager = new TranslationSessionManager({ transport, system: { start() {}, stop() {} }, platform: 'darwin', waitTimeout: 100 });
    const commands: string[] = [];
    manager.on('capture-command', (command: CaptureCommand) => {
      commands.push(command.action);
      manager.captureReady({ command_id: command.command_id, ok: command.action === 'stop', error: '麦克风权限已拒绝' });
    });
    managers.push(manager);
    await expect(start(manager)).rejects.toThrow('权限已拒绝');
    expect(transport.connectionEpoch).toBe(0);
    expect(commands).toEqual(['prepare', 'stop']);
    expect(manager.getSnapshot().status).toBe('failed');
  });
  it('keeps a pending OS permission request cancellable beyond the normal 15-second timeout without opening WS', async () => {
    vi.useFakeTimers();
    const transport = new FakeTransport();
    const manager = new TranslationSessionManager({ transport, system: { start() {}, stop() {} }, platform: 'darwin' });
    const commands: string[] = [];
    manager.on('capture-command', (command: CaptureCommand) => {
      commands.push(command.action);
      if (command.action === 'stop') manager.captureReady({ command_id: command.command_id, ok: true });
    });
    // Attach the rejection handler before advancing timers, including on a regression.
    const pending = start(manager).then(() => null, error => error as Error);
    try {
      await vi.advanceTimersByTimeAsync(15_001);
      expect(manager.getSnapshot().status).toBe('preparing');
      expect(transport.connectionEpoch).toBe(0);
      expect(transport.messages).toEqual([]);
      expect((await manager.cancelStart()).status).toBe('idle');
      expect((await pending)?.message).toBe('准备已取消');
      expect(commands).toEqual(['prepare', 'stop']);
      expect(transport.connectionEpoch).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      try { await manager.cancelStart(); await pending; await manager.logout({ discardUnsaved: true }); }
      finally { vi.clearAllTimers(); vi.useRealTimers(); }
    }
  });
  it('expires preparation at 90 seconds independently of shorter transport deadlines and cleans the host without WS', async () => {
    vi.useFakeTimers();
    const transport = new FakeTransport(); const stopSystem = vi.fn();
    const manager = new TranslationSessionManager({ transport, system: { start() {}, stop: stopSystem }, platform: 'darwin', waitTimeout: 100 });
    const commands: string[] = [];
    manager.on('capture-command', (command: CaptureCommand) => {
      commands.push(command.action);
      if (command.action === 'stop') manager.captureReady({ command_id: command.command_id, ok: true });
    });
    const pending = start(manager).then(() => null, error => error as Error);
    try {
      await vi.advanceTimersByTimeAsync(89_999);
      expect(manager.getSnapshot().status).toBe('preparing');
      expect(transport.connectionEpoch).toBe(0);
      await vi.advanceTimersByTimeAsync(1);
      expect((await pending)?.message).toContain('CAPTURE_PERMISSION_TIMEOUT');
      expect(manager.getSnapshot()).toMatchObject({ status: 'failed', connection: 'closed', error: expect.stringContaining('等待音频授权或设备就绪超时') });
      expect(commands).toEqual(['prepare', 'stop']);
      expect(stopSystem).toHaveBeenCalled();
      expect(transport.connectionEpoch).toBe(0);
      expect(transport.messages).toEqual([]);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      try { await manager.cancelStart(); await pending; await manager.logout({ discardUnsaved: true }); }
      finally { vi.clearAllTimers(); vi.useRealTimers(); }
    }
  });
  it('re-authenticates and resumes tracks after a dropped connection', async () => {
    const { manager, transport, frame, advance, captureCommands } = setup();
    await start(manager); frame(); advance(1000);
    transport.emit('closed');
    expect(manager.getSnapshot().status).toBe('reconnecting');
    await new Promise(resolve => setTimeout(resolve, 550));
    expect(manager.getSnapshot().status).toBe('live');
    expect(transport.messages.filter(value => value === 'client.hello')).toHaveLength(2);
    expect(transport.messages).toContain('session.resume');
    expect(captureCommands).toEqual(['prepare', 'start', 'stop', 'prepare', 'start']);
    frame();
    expect(Number(transport.frames.at(-1)!.readBigUInt64BE(24))).toBe(1);
    expect(manager.getSnapshot().gaps[0]?.reason).toBe('network');
  });
  it('does not re-open physical devices while recovering a paused connection', async () => {
    const { manager, transport, captureCommands } = setup();
    await start(manager); await manager.pause();
    transport.emit('closed');
    await new Promise(resolve => setTimeout(resolve, 550));
    expect(manager.getSnapshot().status).toBe('paused');
    expect(captureCommands.filter(value => value === 'prepare')).toHaveLength(1);
  });
  it('cancels an obsolete automatic reconnect after the user manually resumes', async () => {
    const { manager, transport } = setup();
    await start(manager); await manager.pause();
    transport.emit('closed');
    await manager.resume();
    await new Promise(resolve => setTimeout(resolve, 550));
    expect(manager.getSnapshot().status).toBe('live');
    expect(transport.connectionEpoch).toBe(2);
  });
  it('closes the socket after server-initiated draining and completion', async () => {
    const { manager, transport } = setup(); await start(manager);
    transport.server('session.draining', { session: { ...session, status: 'draining' } });
    await new Promise(resolve => setTimeout(resolve, 10));
    transport.server('session.completed', { session: { ...session, status: 'completed' } });
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(manager.getSnapshot().status).toBe('completed');
    expect(transport.closed).toBe(true);
    expect(manager.getSnapshot().connection).toBe('closed');
  });
  it('drains the server after a renderer crash without waiting for a dead capture host', async () => {
    const { manager, transport } = setup(); await start(manager);
    manager.removeAllListeners('capture-command');
    const ended = await manager.captureHostLost();
    expect(ended.status).toBe('completed');
    expect(transport.messages).toContain('session.stop');
    expect(ended.segments[0]?.translation_text).toBe('你好');
    expect(transport.closed).toBe(true);
    await expect(start(manager)).rejects.toThrow('窗口尚未就绪');
  });
  it('still saves the session when its capture host crashes during pause flushing', async () => {
    const { manager, transport } = setup(); await start(manager);
    manager.removeAllListeners('capture-command');
    let observeStop!: () => void;
    const flushing = new Promise<void>(resolve => { observeStop = resolve; });
    manager.on('capture-command', (command: CaptureCommand) => { if (command.action === 'stop') observeStop(); });
    const pausing = manager.pause().catch(error => error as Error);
    await flushing;
    const ended = await manager.captureHostLost();
    await pausing;
    expect(ended.status).toBe('completed');
    expect(transport.messages).toContain('session.stop');
    expect(ended.segments[0]?.translation_text).toBe('你好');
  });
  it('retains unsaved text on logout until explicitly discarded', async () => {
    const { manager, transport } = setup(); await start(manager);
    transport.server('transcript.final', { segment });
    transport.emit('closed');
    await manager.stop();
    await expect(manager.logout()).rejects.toThrow('UNSAVED_TRANSCRIPT');
    expect(manager.getSnapshot().segments).toHaveLength(1);
    await manager.logout({ discardUnsaved: true });
    expect(manager.getSnapshot().segments).toHaveLength(0);
  });
  it('does not overwrite unconfirmed text when starting a new session', async () => {
    const { manager, transport } = setup(); await start(manager);
    transport.server('transcript.final', { segment });
    transport.emit('closed');
    await manager.stop();
    await expect(start(manager)).rejects.toThrow('UNSAVED_TRANSCRIPT');
    expect(manager.getSnapshot().segments[0]?.source_text).toBe('Hello');
    expect(transport.connectionEpoch).toBe(1);
  });
  it('stops immediately when resume is waiting for a new permission prompt', async () => {
    const { manager, transport } = setup(); await start(manager); await manager.pause();
    manager.removeAllListeners('capture-command');
    let observedPrepare!: () => void;
    const preparing = new Promise<void>(resolve => { observedPrepare = resolve; });
    manager.on('capture-command', (command: CaptureCommand) => {
      if (command.action === 'prepare') observedPrepare();
      else manager.captureReady({ command_id: command.command_id, ok: true });
    });
    const resuming = manager.resume().catch(error => error as Error);
    await preparing;
    const stopped = await manager.stop();
    expect((await resuming as Error).message).toBe('恢复已取消');
    expect(stopped.status).toBe('completed');
    expect(transport.messages).not.toContain('session.resume');
  });
  it('cancels a hung permission prompt without starting WS, and ignores its late acknowledgement', async () => {
    const transport = new FakeTransport();
    const manager = new TranslationSessionManager({ transport, system: { start() {}, stop() {} }, platform: 'darwin', waitTimeout: 5000 });
    managers.push(manager);
    let initialPrepare: CaptureCommand | undefined;
    let currentEpoch = -1;
    const commands: string[] = [];
    let observedPrepare!: () => void;
    const preparing = new Promise<void>(resolve => { observedPrepare = resolve; });
    manager.on('capture-command', (command: CaptureCommand) => {
      commands.push(command.action);
      if (!initialPrepare && command.action === 'prepare') { initialPrepare = command; observedPrepare(); return; }
      if (command.action === 'start') currentEpoch = command.epoch;
      manager.captureReady({ command_id: command.command_id, ok: true });
    });
    const pendingStart = start(manager).catch(error => error as Error);
    await preparing;
    const canceled = await manager.cancelStart();
    expect(canceled.status).toBe('idle');
    expect(canceled.error).toBeNull();
    expect((await pendingStart as Error).message).toBe('准备已取消');
    expect(transport.connectionEpoch).toBe(0);
    expect(commands).toEqual(['prepare', 'stop']);

    await start(manager);
    manager.captureReady({ command_id: initialPrepare!.command_id, ok: true });
    const captured_at_ms = performance.timeOrigin + performance.now();
    manager.pushFrame({ source: 'mic', data: new Uint8Array(1280), captured_at_ms, epoch: initialPrepare!.epoch });
    expect(transport.frames).toHaveLength(0);
    expect(manager.getSnapshot().status).toBe('live');
    manager.pushFrame({ source: 'mic', data: new Uint8Array(1280), captured_at_ms, epoch: currentEpoch });
    expect(transport.frames).toHaveLength(1);
    expect(transport.messages.filter(value => value === 'session.start')).toHaveLength(1);
  });
});
describe('subtitle identity and timestamps', () => {
  it('does not overwrite a retry with an old complete event', () => {
    const current = { ...segment, translation_revision: 2, translation_text: '你好' };
    expect(applySegmentEvent([current], { type: 'translation.final', segment })[0]).toEqual(current);
  });
  it('does not compress gaps between capture packets', () => {
    const offsets: number[] = []; const buffer = new TimedPcmAccumulator((_frame, offset) => offsets.push(offset));
    buffer.push(Buffer.alloc(640), 0); buffer.push(Buffer.alloc(1280), 10_000_000);
    expect(offsets).toEqual([0, 10_000_000]);
  });
});
describe('Node WebSocket transport', () => {
  it('decodes Buffer text, rejecting binary and malformed objects', () => {
    expect(decodeMessage(Buffer.from('{"type":"ready"}'), false)).toEqual({ type: 'ready' });
    expect(decodeMessage(Buffer.from('{"type":"ready"}'), true)).toBeNull(); expect(decodeMessage(Buffer.from('[]'), false)).toBeNull();
  });
  it('uses Bearer auth and receives a real Node ws ready message', async () => {
    const server = new WebSocketServer({ port: 0 }); await new Promise<void>(resolve => server.once('listening', resolve));
    let authorization: string | undefined;
    server.on('connection', (socket, request) => { authorization = request.headers.authorization; socket.on('message', () => socket.send(JSON.stringify({ type: 'ready' }))); });
    const transport = new SocketTransport(); const address = server.address(); if (!address || typeof address === 'string') throw new Error('Missing test port');
    await transport.connect(`ws://127.0.0.1:${address.port}`, 'test-only-token');
    const received = new Promise(resolve => transport.once('message', resolve)); transport.send({ type: 'client.hello', protocol: 'translation.v1' });
    expect(await received).toEqual({ type: 'ready' }); expect(authorization).toBe('Bearer test-only-token'); transport.close();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  it('distinguishes rejected authentication from a general network failure', async () => {
    const server = createServer((_request, response) => { response.writeHead(401); response.end(); });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address(); if (!address || typeof address === 'string') throw new Error('Missing test port');
    const transport = new SocketTransport();
    try { await expect(transport.connect(`ws://127.0.0.1:${address.port}`, 'expired-test-token')).rejects.toThrow('登录已失效'); }
    finally { transport.close(); await new Promise<void>(resolve => server.close(() => resolve())); }
  });
  it('detects a half-open network connection when the peer stops answering pings', async () => {
    const server = new WebSocketServer({ port: 0, autoPong: false });
    await new Promise<void>(resolve => server.once('listening', resolve));
    const address = server.address(); if (!address || typeof address === 'string') throw new Error('Missing test port');
    const transport = new SocketTransport(10, 20);
    await transport.connect(`ws://127.0.0.1:${address.port}`, 'test-only-token');
    const closed = new Promise(resolve => transport.once('closed', resolve));
    try { expect(await closed).toBe(1006); }
    finally { transport.close(); await new Promise<void>(resolve => server.close(() => resolve())); }
  });
});
