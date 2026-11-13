import { useEffect } from 'react';
import type { CaptureCommand, AudioSource, TranslationAPI } from '../../../electron/translation/contracts';
import { errorMessage } from './presentation';
interface Handle { context: AudioContext; node: AudioWorkletNode; flush: () => Promise<void>; removeEnded: () => void; }
interface CaptureRun { streams: Map<AudioSource, MediaStream>; handles: Map<AudioSource, Handle>; cancelled: boolean; epoch: number; cleanup?: Promise<void>; }
type CaptureBridge = Pick<TranslationAPI, 'onCaptureCommand' | 'captureReady' | 'captureFailed' | 'sendFrame' | 'captureHostReady'>;
/** Each preparation owns its resources, so a late permission result can never close a newer run. */
export function installCaptureHost(api: CaptureBridge, isMac = /Mac/i.test(navigator.userAgent)) {
  let disposed = false; let current: CaptureRun | null = null;
  const valid = (run: CaptureRun) => !disposed && !run.cancelled && current === run;
  function stopRun(run: CaptureRun): Promise<void> {
    run.cancelled = true;
    if (run.cleanup) return run.cleanup;
    run.cleanup = (async () => {
      await Promise.all([...run.handles.values()].map(async handle => {
        handle.removeEnded();
        try { await handle.flush(); }
        finally { handle.node.disconnect(); await handle.context.close().catch(() => {}); }
      }));
      run.handles.clear();
      for (const stream of run.streams.values()) stream.getTracks().forEach(track => track.stop());
      run.streams.clear();
    })();
    return run.cleanup;
  }
  async function prepare(source: AudioSource, command: CaptureCommand, run: CaptureRun) {
    if (source === 'system' && !isMac) return;
    const deviceId = source === 'mic' ? command.mic_device_id : command.system_device_id;
    let stream: MediaStream;
    const nativeSystem = source === 'system' && !deviceId;
    const systemPermission = '请在“系统设置 → 隐私与安全性 → 屏幕与系统录音（仅系统音频录制）”中允许本应用；开发模式也可能需要授权启动它的终端或 IDE。';
    try {
      if (nativeSystem) {
        if (command.system_audio_available === false) throw new Error('SYSTEM_AUDIO_UNAVAILABLE: 当前 macOS 不支持本应用的原生系统音频采集（需要 macOS 14.2 或更新版本）。请在设备检测中选择已配置的虚拟音频输入，或主动改用麦克风。');
        stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
      } else {
        stream = await navigator.mediaDevices.getUserMedia({ audio: { ...(deviceId ? { deviceId: { exact: deviceId } } : {}), channelCount: 1, echoCancellation: source === 'mic', noiseSuppression: source === 'mic', autoGainControl: false } });
      }
    } catch (error) {
      const name = error instanceof Error ? error.name : '';
      if (name === 'NotAllowedError' || name === 'SecurityError') throw new Error(nativeSystem ? `SYSTEM_AUDIO_PERMISSION_DENIED: 系统音频权限未获允许或请求已取消。${systemPermission}` : 'CAPTURE_PERMISSION_DENIED: 音频输入权限未获允许。请在系统隐私设置中允许麦克风访问，再重新检测所选设备。');
      if (name === 'NotFoundError' || name === 'OverconstrainedError') throw new Error('CAPTURE_DEVICE_NOT_FOUND: 所选音频设备当前不可用，请连接设备并刷新设备列表，或主动重新选择输入。');
      if (name === 'NotReadableError') throw new Error(nativeSystem ? `SYSTEM_AUDIO_UNREADABLE: 系统音频无法启动。${systemPermission}确认权限后重新开始，或主动改用麦克风。` : 'CAPTURE_DEVICE_UNREADABLE: 所选音频设备无法读取，可能被占用或已断开。请重新检测设备。');
      throw error;
    }
    // Permission UI cannot be cancelled programmatically. Dispose its eventual stream immediately.
    if (!valid(run)) { stream.getTracks().forEach(track => track.stop()); throw new Error('准备已取消'); }
    if (!stream.getAudioTracks().some(track => track.readyState === 'live')) {
      stream.getTracks().forEach(track => track.stop());
      throw new Error(nativeSystem ? `SYSTEM_AUDIO_NO_TRACK: 系统音频采集没有返回可用音轨。${systemPermission}检查后重新开始，或通过页面按钮主动改用麦克风。` : 'CAPTURE_NO_AUDIO_TRACK: 所选音频输入没有可用音轨，请重新检测设备。');
    }
    // Chromium requires a video request for getDisplayMedia, but the translation
    // host owns audio only. Release every video track immediately after acquisition.
    for (const video of stream.getVideoTracks()) { video.stop(); stream.removeTrack(video); }
    run.streams.set(source, stream);
  }
  async function start(source: AudioSource, command: CaptureCommand, run: CaptureRun) {
    if (source === 'system' && !isMac) return;
    if (run.handles.has(source)) return;
    const stream = run.streams.get(source);
    if (!stream || !stream.getAudioTracks().some(track => track.readyState === 'live')) throw new Error('音频设备已断开，请重新检测设备后开始');
    const context = new AudioContext({ sampleRate: 16000 });
    try {
      await context.audioWorklet.addModule('./translation-processor.js'); await context.resume();
      if (!valid(run)) throw new Error('准备已取消');
      const origin = performance.timeOrigin + performance.now() - context.currentTime * 1000;
      const node = new AudioWorkletNode(context, 'translation-capture', { numberOfInputs: 1, numberOfOutputs: 0 });
      const flushes = new Map<string, () => void>();
      node.port.onmessage = (event: MessageEvent<{ type: string; samples?: ArrayBuffer; time?: number; id?: string }>) => {
        if (event.data.type === 'flushed') { flushes.get(event.data.id || '')?.(); flushes.delete(event.data.id || ''); return; }
        if (!event.data.samples) return;
        const samples = new Float32Array(event.data.samples); const pcm = new Int16Array(samples.length);
        for (let i = 0; i < samples.length; i++) pcm[i] = Math.round(Math.max(-1, Math.min(1, samples[i] ?? 0)) * 32767);
        api.sendFrame({ source, data: new Uint8Array(pcm.buffer), captured_at_ms: origin + (event.data.time ?? 0) * 1000, epoch: command.epoch });
      };
      const flush = () => new Promise<void>(resolve => {
        const id = crypto.randomUUID(); const timer = setTimeout(() => { flushes.delete(id); resolve(); }, 1000);
        flushes.set(id, () => { clearTimeout(timer); resolve(); }); node.port.postMessage({ type: 'flush', id });
      });
      context.createMediaStreamSource(stream).connect(node);
      const onEnded = () => { void api.captureFailed({ source, error: `${source === 'mic' ? '麦克风' : '系统音频'}采集已停止，请检查设备或共享权限`, epoch: command.epoch }); };
      stream.getAudioTracks().forEach(track => track.addEventListener('ended', onEnded));
      run.handles.set(source, { context, node, flush, removeEnded: () => stream.getAudioTracks().forEach(track => track.removeEventListener('ended', onEnded)) });
    } catch (error) { await context.close().catch(() => {}); throw error; }
  }
  async function handle(command: CaptureCommand) {
    if (command.action === 'stop') {
      // This path intentionally bypasses any pending getUserMedia/getDisplayMedia promise.
      const previous = current;
      if (previous && command.epoch >= previous.epoch) { current = null; await stopRun(previous); }
      await api.captureReady({ command_id: command.command_id, ok: true }); return;
    }
    if (current && command.epoch < current.epoch) { await api.captureReady({ command_id: command.command_id, ok: false, error: '准备已取消' }); return; }
    let run: CaptureRun | null = current;
    if (command.action === 'prepare') {
      const previous = current;
      run = { streams: new Map(), handles: new Map(), cancelled: false, epoch: command.epoch };
      current = run;
      if (previous) await stopRun(previous);
    }
    if (!run || !valid(run)) { await api.captureReady({ command_id: command.command_id, ok: false, error: '准备已取消' }); return; }
    const owned = run;
    owned.epoch = command.epoch;
    try {
      for (const track of command.tracks) {
        if (!valid(owned)) throw new Error('准备已取消');
        if (command.action === 'prepare') await prepare(track.source, command, owned);
        else await start(track.source, command, owned);
      }
      if (!valid(owned)) throw new Error('准备已取消');
      await api.captureReady({ command_id: command.command_id, ok: true });
    } catch (error) {
      await stopRun(owned);
      if (current === owned) current = null;
      await api.captureReady({ command_id: command.command_id, ok: false, error: errorMessage(error) });
    }
  }
  const unsubscribe = api.onCaptureCommand(command => { void handle(command).catch(() => { /* Main process may be closed during shutdown. */ }); });
  void api.captureHostReady().catch(() => { /* A closed main process cannot accept a host registration. */ });
  return () => { disposed = true; unsubscribe(); const previous = current; current = null; if (previous) void stopRun(previous); };
}
/** Root-only host: route changes never recreate media streams or clocks. */
export default function CaptureHost() {
  useEffect(() => { const api = window.electronAPI?.translation; if (api) return installCaptureHost(api); }, []);
  return null;
}
