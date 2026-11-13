import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CaptureCommand, CaptureFailure, CaptureFrame, CaptureReady } from '../../../electron/translation/contracts';
import { installCaptureHost } from './CaptureHost';
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(r => { resolve = r; });
  return { promise, resolve };
}
function streamFixture() {
  const stop = vi.fn();
  const track = { readyState: 'live', stop, addEventListener: vi.fn(), removeEventListener: vi.fn() };
  return { stream: { getTracks: () => [track], getAudioTracks: () => [track], getVideoTracks: () => [], removeTrack: vi.fn() } as unknown as MediaStream, stop };
}
function setup(isMac = false) {
  let listener!: (command: CaptureCommand) => void;
  const api = {
    onCaptureCommand: vi.fn((callback: (command: CaptureCommand) => void) => { listener = callback; return vi.fn(); }),
    captureHostReady: vi.fn(async () => {}),
    captureReady: vi.fn(async (_result: CaptureReady) => {}),
    captureFailed: vi.fn(async (_result: CaptureFailure) => {}),
    sendFrame: vi.fn((_frame: CaptureFrame) => {}),
  };
  const dispose = installCaptureHost(api, isMac);
  const send = (id: string, action: CaptureCommand['action'], epoch: number) => listener({ command_id: id, action, epoch, tracks: [{ source: 'mic', source_language: 'zh', target_language: 'en' }] });
  return { api, dispose, send, command: (command: CaptureCommand) => listener(command) };
}
afterEach(() => vi.unstubAllGlobals());
describe('capture preparation cancellation', () => {
  it('rejects unavailable native Mac system audio before opening a permission request', async () => {
    const display = vi.fn(); const media = vi.fn();
    vi.stubGlobal('navigator', { mediaDevices: { getDisplayMedia: display, getUserMedia: media } });
    const { api, command, dispose } = setup(true);
    command({ command_id: 'old-mac', action: 'prepare', epoch: 0, system_picker_available: false, system_audio_available: false, tracks: [{ source: 'system', source_language: 'en', target_language: 'zh' }] });
    await vi.waitFor(() => expect(api.captureReady).toHaveBeenCalledWith(expect.objectContaining({ command_id: 'old-mac', ok: false, error: expect.stringContaining('macOS 14.2') })));
    expect(display).not.toHaveBeenCalled(); expect(media).not.toHaveBeenCalled(); dispose();
  });
  it('allows an explicitly selected virtual input on a Mac without native system audio', async () => {
    const captured = streamFixture(); const media = vi.fn(async () => captured.stream); const display = vi.fn();
    vi.stubGlobal('navigator', { mediaDevices: { getDisplayMedia: display, getUserMedia: media } });
    const { api, command, dispose } = setup(true);
    command({ command_id: 'virtual', action: 'prepare', epoch: 0, system_picker_available: false, system_audio_available: false, system_device_id: 'virtual-input', tracks: [{ source: 'system', source_language: 'en', target_language: 'zh' }] });
    await vi.waitFor(() => expect(api.captureReady).toHaveBeenCalledWith({ command_id: 'virtual', ok: true }));
    expect(media).toHaveBeenCalledWith({ audio: { deviceId: { exact: 'virtual-input' }, channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    expect(display).not.toHaveBeenCalled(); dispose(); await vi.waitFor(() => expect(captured.stop).toHaveBeenCalledOnce());
  });
  it('releases a video-only stream, reports no usable audio, and never silently opens the microphone', async () => {
    const video = { readyState: 'live', stop: vi.fn() };
    const display = vi.fn(async () => ({ getTracks: () => [video], getAudioTracks: () => [], getVideoTracks: () => [video], removeTrack: vi.fn() }));
    const media = vi.fn(); vi.stubGlobal('navigator', { mediaDevices: { getDisplayMedia: display, getUserMedia: media } });
    const { api, command, dispose } = setup(true);
    command({ command_id: 'video-only', action: 'prepare', epoch: 1, system_audio_available: true, tracks: [{ source: 'system', source_language: 'en', target_language: 'zh' }] });
    await vi.waitFor(() => expect(api.captureReady).toHaveBeenCalledWith(expect.objectContaining({ command_id: 'video-only', ok: false, error: expect.stringContaining('SYSTEM_AUDIO_NO_TRACK') })));
    expect(video.stop).toHaveBeenCalledOnce(); expect(media).not.toHaveBeenCalled(); expect(api.sendFrame).not.toHaveBeenCalled(); dispose();
  });
  it('keeps live native audio, immediately releases compatibility video, and closes audio only when explicitly stopped', async () => {
    const audio = { readyState: 'live', stop: vi.fn() }; const video = { readyState: 'live', stop: vi.fn() }; let tracks = [audio, video];
    const removeTrack = vi.fn((track: typeof video) => { tracks = tracks.filter(item => item !== track); });
    const display = vi.fn(async () => ({ getTracks: () => tracks, getAudioTracks: () => [audio], getVideoTracks: () => tracks.filter(item => item === video), removeTrack }));
    vi.stubGlobal('navigator', { mediaDevices: { getDisplayMedia: display } });
    const { api, command, send, dispose } = setup(true);
    command({ command_id: 'native', action: 'prepare', epoch: 1, system_audio_available: true, system_picker_available: false, tracks: [{ source: 'system', source_language: 'en', target_language: 'zh' }] });
    await vi.waitFor(() => expect(api.captureReady).toHaveBeenCalledWith({ command_id: 'native', ok: true }));
    expect(display).toHaveBeenCalledWith({ video: true, audio: true }); expect(video.stop).toHaveBeenCalledOnce(); expect(removeTrack).toHaveBeenCalledWith(video); expect(audio.stop).not.toHaveBeenCalled(); expect(api.sendFrame).not.toHaveBeenCalled();
    send('stop-native', 'stop', 2); await vi.waitFor(() => expect(audio.stop).toHaveBeenCalledOnce()); dispose();
  });
  it('reports ended audio and permission rejection, then allows a new explicit microphone preparation', async () => {
    const stopped = { readyState: 'ended', stop: vi.fn() };
    const display = vi.fn().mockResolvedValueOnce({ getTracks: () => [stopped], getAudioTracks: () => [stopped] }).mockRejectedValueOnce(new DOMException('denied', 'NotAllowedError'));
    const mic = streamFixture(); const media = vi.fn(async () => mic.stream); vi.stubGlobal('navigator', { mediaDevices: { getDisplayMedia: display, getUserMedia: media } });
    const { api, command, send, dispose } = setup(true);
    const system = { action: 'prepare' as const, system_audio_available: true, tracks: [{ source: 'system' as const, source_language: 'en' as const, target_language: 'zh' as const }] };
    command({ ...system, command_id: 'ended', epoch: 1 }); await vi.waitFor(() => expect(api.captureReady).toHaveBeenCalledWith(expect.objectContaining({ command_id: 'ended', ok: false, error: expect.stringContaining('SYSTEM_AUDIO_NO_TRACK') })));
    expect(stopped.stop).toHaveBeenCalledOnce();
    command({ ...system, command_id: 'denied', epoch: 2 }); await vi.waitFor(() => expect(api.captureReady).toHaveBeenCalledWith(expect.objectContaining({ command_id: 'denied', ok: false, error: expect.stringContaining('SYSTEM_AUDIO_PERMISSION_DENIED') })));
    expect(media).not.toHaveBeenCalled();
    send('explicit-mic', 'prepare', 3); await vi.waitFor(() => expect(api.captureReady).toHaveBeenCalledWith({ command_id: 'explicit-mic', ok: true })); expect(media).toHaveBeenCalledOnce(); dispose();
  });
  it('acknowledges stop while permission is pending and isolates a late old stream from a new preparation', async () => {
    const first = deferred<MediaStream>(); const second = deferred<MediaStream>();
    const media = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: media } });
    const audioContext = vi.fn(); vi.stubGlobal('AudioContext', audioContext);
    const { api, dispose, send } = setup();
    send('old-prepare', 'prepare', 0);
    expect(media).toHaveBeenCalledTimes(1);
    send('cancel', 'stop', 1);
    await vi.waitFor(() => expect(api.captureReady).toHaveBeenCalledWith({ command_id: 'cancel', ok: true }));
    send('new-prepare', 'prepare', 2);
    expect(media).toHaveBeenCalledTimes(2);
    const oldStream = streamFixture(); const newStream = streamFixture();
    second.resolve(newStream.stream);
    await vi.waitFor(() => expect(api.captureReady).toHaveBeenCalledWith({ command_id: 'new-prepare', ok: true }));
    send('stale-start', 'start', 1);
    await vi.waitFor(() => expect(api.captureReady).toHaveBeenCalledWith({ command_id: 'stale-start', ok: false, error: '准备已取消' }));
    first.resolve(oldStream.stream);
    await vi.waitFor(() => expect(oldStream.stop).toHaveBeenCalledOnce());
    expect(newStream.stop).not.toHaveBeenCalled();
    expect(audioContext).not.toHaveBeenCalled();
    expect(api.sendFrame).not.toHaveBeenCalled();
    send('new-stop', 'stop', 3);
    await vi.waitFor(() => expect(newStream.stop).toHaveBeenCalledOnce());
    dispose();
  });
  it('closes a permission result that arrives after the host unmounts', async () => {
    const pending = deferred<MediaStream>();
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: () => pending.promise } });
    const { api, dispose, send } = setup();
    send('preparing', 'prepare', 0); dispose();
    const acquired = streamFixture(); pending.resolve(acquired.stream);
    await vi.waitFor(() => expect(acquired.stop).toHaveBeenCalledOnce());
    expect(api.sendFrame).not.toHaveBeenCalled();
  });
});
