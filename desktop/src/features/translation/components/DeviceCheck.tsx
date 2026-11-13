import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Mic, RefreshCw, Volume2 } from 'lucide-react';
import { enumerateAudioInputs, type AudioInputDevice } from '../../../utils/audioDevices';
import { translationApi, type TranslationPreflight } from '../../../api/translation';
import { useLocalPreferences } from '../local-preferences';
import { errorMessage } from '../presentation';
import { captureFailureDescription } from '../capture-recovery';
import { ErrorNotice, Modal } from './Primitives';
import type { CaptureCapabilities } from '../../../../electron/translation/contracts';
export default function DeviceCheck({ onClose }: { onClose: () => void }) {
  const [devices, setDevices] = useState<AudioInputDevice[]>([]);
  const [devicesLoaded, setDevicesLoaded] = useState(false); const [devicesLoading, setDevicesLoading] = useState(false); const deviceRead = useRef(0);
  const [error, setError] = useState(''); const [checking, setChecking] = useState(false);
  const [level, setLevel] = useState(0); const [testMessage, setTestMessage] = useState('尚未检测');
  const [server, setServer] = useState<TranslationPreflight | null>(null); const [serverError, setServerError] = useState(''); const [serverBusy, setServerBusy] = useState(false);
  const [capabilities, setCapabilities] = useState<CaptureCapabilities | null>(null);
  const { preferences, update } = useLocalPreferences();
  const stop = useRef<() => void>(() => {}); const request = useRef<AbortController | null>(null);
  const closed = useRef(false); const testVersion = useRef(0);
  const isMac = capabilities ? capabilities.platform === 'darwin' : /Mac/i.test(navigator.userAgent);
  const refreshDevices = useCallback(async () => {
    const version = ++deviceRead.current; setDevicesLoading(true);
    try { const found = await enumerateAudioInputs(); if (!closed.current && version === deviceRead.current) { setDevices(found); setDevicesLoaded(true); } }
    catch (e) { if (!closed.current && version === deviceRead.current) setError(errorMessage(e)); }
    finally { if (!closed.current && version === deviceRead.current) setDevicesLoading(false); }
  }, []);
  useEffect(() => {
    closed.current = false; void refreshDevices();
    const changed = () => { void refreshDevices(); };
    navigator.mediaDevices?.addEventListener('devicechange', changed);
    return () => { closed.current = true; deviceRead.current++; testVersion.current++; request.current?.abort(); stop.current(); navigator.mediaDevices?.removeEventListener('devicechange', changed); };
  }, [refreshDevices]);
  useEffect(() => { let disposed = false; void window.electronAPI?.translation.getCaptureCapabilities().then(value => { if (!disposed) setCapabilities(value); }).catch(e => { if (!disposed) setError(errorMessage(e)); }); return () => { disposed = true; }; }, []);
  const checkServer = async () => {
    request.current?.abort(); const controller = new AbortController(); request.current = controller;
    setServerBusy(true); setServerError(''); setServer(null);
    try { const report = await translationApi.preflight(true, controller.signal); if (!closed.current && request.current === controller) setServer(report); }
    catch (e) { if (!closed.current && !controller.signal.aborted) setServerError(errorMessage(e)); }
    finally { if (!closed.current && request.current === controller) setServerBusy(false); }
  };
  const test = async () => {
    stop.current(); const version = ++testVersion.current; setChecking(true); setError(''); setTestMessage('正在请求麦克风权限…');
    let acquired: MediaStream | null = null; let context: AudioContext | null = null;
    const valid = () => !closed.current && version === testVersion.current;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: preferences.micDeviceId ? { deviceId: { exact: preferences.micDeviceId } } : true }); acquired = stream;
      if (!valid()) { stream.getTracks().forEach(t => t.stop()); return; }
      context = new AudioContext(); const audioContext = context; await audioContext.resume();
      if (!valid()) { stream.getTracks().forEach(t => t.stop()); await audioContext.close(); return; }
      const analyser = audioContext.createAnalyser(); analyser.fftSize = 256; audioContext.createMediaStreamSource(stream).connect(analyser);
      const values = new Uint8Array(analyser.fftSize); let peak = 0; setTestMessage('请说话，本地检测持续 5 秒…');
      const interval = setInterval(() => { analyser.getByteTimeDomainData(values); const next = Math.min(1, Math.sqrt(values.reduce((sum, x) => sum + ((x - 128) / 128) ** 2, 0) / values.length) * 5); peak = Math.max(peak, next); if (valid()) setLevel(next); }, 80);
      const timer = setTimeout(() => stop.current(), 5000);
      stop.current = () => { clearInterval(interval); clearTimeout(timer); stream.getTracks().forEach(t => t.stop()); void audioContext.close().catch(() => {}); if (valid()) { setChecking(false); setLevel(0); setTestMessage(peak > .025 ? '已检测到麦克风声音' : '已取得权限，但未检测到明显声音，请检查设备和输入音量'); } };
      if (valid()) await refreshDevices();
    } catch (e) { acquired?.getTracks().forEach(track => track.stop()); if (context) void context.close().catch(() => {}); if (valid()) { setError(errorMessage(e)); setChecking(false); setTestMessage('麦克风检测失败'); } }
  };
  const stopTest = () => { stop.current(); testVersion.current++; setChecking(false); setLevel(0); setTestMessage('检测已停止'); };
  const missingMic = devicesLoaded && !!preferences.micDeviceId && !devices.some(device => device.deviceId === preferences.micDeviceId);
  const missingSystem = devicesLoaded && !!preferences.systemDeviceId && !devices.some(device => device.deviceId === preferences.systemDeviceId);
  return <Modal title="音频设备与连接检测" onClose={onClose}>
    <p className="tr-muted text-xs leading-6 mb-3">服务检测不会请求录音权限。它会验证语音服务初始化和一次固定短句翻译，不能代替真实语音质量测试。</p>
    <div className="tr-row mb-3"><span className="text-sm mr-auto inline-flex items-center gap-1">{server?.ready && <Check size={14} />}{serverBusy ? '正在验证服务连接…' : server ? server.ready ? '服务连接验证通过' : '服务尚未就绪' : '服务连接尚未检测'}</span><button className="tr-button" disabled={serverBusy} onClick={() => void checkServer()}><RefreshCw size={13} className={serverBusy ? 'animate-spin' : ''} />{serverBusy ? '检测中…' : '检测服务连接'}</button></div>
    {server && <div className="tr-notice mb-4"><span>语音识别：{server.asr.message}<br />文本翻译：{server.translation.message}</span></div>}{serverError && <ErrorNotice message={serverError} retry={() => void checkServer()} />}
    <div className="tr-between mt-5 mb-3"><span className="text-xs tr-muted">插入设备或安装虚拟声卡后刷新列表。选择会保留，直到你主动修改。</span><button className="tr-button" disabled={devicesLoading || checking} onClick={() => void refreshDevices()}><RefreshCw size={12} className={devicesLoading ? 'animate-spin' : ''} />刷新设备</button></div><div className="tr-field"><label>麦克风</label><select className="tr-select" aria-label="麦克风设备" disabled={checking} value={preferences.micDeviceId} onChange={e => void update({ micDeviceId: e.target.value }).catch(e => setError(errorMessage(e)))}><option value="">系统默认麦克风</option>{missingMic && <option value={preferences.micDeviceId} disabled>已保存的麦克风当前不可用，请重新选择</option>}{devices.filter(d => !d.isVirtual).map(d => <option value={d.deviceId} key={d.deviceId}>{d.label}</option>)}</select></div>
    {isMac && <div className="tr-field"><label>系统音频输入</label><select className="tr-select" aria-label="系统音频输入设备" disabled={checking} value={preferences.systemDeviceId} onChange={e => void update({ systemDeviceId: e.target.value }).catch(e => setError(errorMessage(e)))}><option value="" disabled={capabilities?.system_audio_available === false}>{capabilities?.system_audio_available === false ? '当前系统需要选择已配置的音频输入' : '系统音频（无需虚拟声卡）'}</option>{missingSystem && <option value={preferences.systemDeviceId} disabled>已保存的系统音频输入当前不可用，请重新选择</option>}{devices.map(d => <option value={d.deviceId} key={d.deviceId}>{d.label}{d.isVirtual ? ' · 虚拟声卡' : ' · 请确认已路由系统声音'}</option>)}</select></div>}
    {(missingMic || missingSystem) && <div className="tr-notice mb-3" role="status"><span>已保存的设备不在当前列表中，可能已拔出或缺少访问权限。请连接设备后刷新，或主动选择其他输入；应用不会自动替换音源。</span></div>}
    <div className="tr-row mb-2"><Mic size={15} /><span className="tr-muted text-xs">麦克风电平</span><div className="tr-meter-track" style={{ flex: 1, height: 7 }}><span style={{ width: `${level * 100}%` }} /></div></div><p className="tr-muted text-xs mb-3" role="status">{testMessage}。测试音频仅在本地处理，不上传。</p>
    <div className="tr-notice mb-4"><Volume2 size={16} /><span>{isMac ? capabilities?.system_audio_available === false ? '当前 macOS 不支持原生系统音频采集（需要 macOS 14.2+）。可以使用已配置并路由系统声音的虚拟输入，或回工作台主动改用麦克风。' : '系统音频可直接采集，无需安装虚拟声卡。请在“系统设置 → 隐私与安全性 → 屏幕与系统录音（仅系统音频录制）”中允许本应用；开发模式可能还需授权启动应用的终端或 IDE。也可主动选择已配置的虚拟输入。' : capabilities?.platform === 'linux' ? '当前平台仅支持麦克风，本版本尚未提供 Linux 系统音频采集。' : 'Windows 使用默认输出设备进行系统回采。请播放一段声音，并在翻译开始后查看系统音频电平。'}双音源场景建议佩戴耳机。此处电平检测仅针对麦克风。</span></div>
    {error && <ErrorNotice message={captureFailureDescription(error)} />}
    <footer>{checking ? <button className="tr-button" onClick={stopTest}>停止检测</button> : <button className="tr-button" onClick={() => void test()}><Mic size={13} />测试麦克风 · 5 秒</button>}<button className="tr-button primary" onClick={onClose}>完成</button></footer>
  </Modal>;
}
