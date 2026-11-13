import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Camera, ImagePlus, ScanText } from 'lucide-react';
import { api } from '../api/client';
import { errorMessage } from '../features/translation/presentation';

type ScreenImage = { id: string; name: string; dataUrl: string };
export function ImageTranslationTool() {
  const [preview, setPreview] = useState(''); const [text, setText] = useState(''); const [error, setError] = useState('');
  const [busy, setBusy] = useState(false); const [screens, setScreens] = useState<ScreenImage[]>([]); const [confidence, setConfidence] = useState(false);
  const [selection, setSelection] = useState<{ x: number; y: number; width: number; height: number } | null>(null);
  const origin = useRef<{ x: number; y: number } | null>(null); const photo = useRef<HTMLImageElement>(null); const input = useRef<HTMLInputElement>(null);
  const loading = useRef(0); const [imageReady, setImageReady] = useState(false);
  const abort = useRef<AbortController | null>(null); const navigate = useNavigate();
  useEffect(() => () => abort.current?.abort(), []);
  const choose = (url: string) => { setImageReady(false); setPreview(url); setSelection(null); setText(''); setConfidence(false); setError(''); setScreens([]); };
  const load = async (file?: File) => {
    if (!file || busy) return;
    const version = ++loading.current;
    setPreview(''); setText(''); setImageReady(false);
    if (!['image/png', 'image/jpeg'].includes(file.type) || file.size > 4 * 1024 * 1024) { setError('请选择 4 MB 以内的 PNG / JPEG 图片'); return; }
    const reader = new FileReader(); reader.onload = () => { if (version === loading.current) choose(String(reader.result)); }; reader.onerror = () => setError('图片读取失败'); reader.readAsDataURL(file);
  };
  const recognize = async () => {
    if (!photo.current || !imageReady || busy) return;
    const image = photo.current; const canvas = document.createElement('canvas');
    const crop = selection && selection.width > .005 && selection.height > .005 ? selection : { x: 0, y: 0, width: 1, height: 1 };
    canvas.width = Math.round(image.naturalWidth * crop.width); canvas.height = Math.round(image.naturalHeight * crop.height);
    canvas.getContext('2d')!.drawImage(image, crop.x * image.naturalWidth, crop.y * image.naturalHeight, canvas.width, canvas.height, 0, 0, canvas.width, canvas.height);
    setBusy(true); setError(''); const controller = new AbortController(); abort.current = controller;
    try {
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'));
      if (!blob || blob.size > 4 * 1024 * 1024) throw new Error('图片区域过大，请缩小选区后重试');
      const form = new FormData(); form.append('file', blob, 'capture.png');
      const result = await api.upload<{ text: string; lines: { confidence: number }[] }>('/api/workspace/ocr', form, { timeoutMs: 50000, signal: controller.signal });
      setText(result.text); setConfidence(result.lines.some(line => line.confidence < 85));
    } catch (e) { if (!controller.signal.aborted) setError(errorMessage(e)); } finally { setBusy(false); abort.current = null; }
  };
  return <section className="tr-card image-tool"><header className="tool-section-heading"><ScanText size={20} /><div><h2>图片与截图翻译</h2><p>选取区域，校对识别文字，再进入对照翻译。</p></div></header><div className="tr-row flex-wrap"><input hidden type="file" accept="image/png,image/jpeg" ref={input} onChange={e => { void load(e.target.files?.[0]); e.target.value = ''; }} /><button className="tr-button" disabled={busy} onClick={() => input.current?.click()}><ImagePlus size={15} />选择图片</button><button className="tr-button" disabled={busy || !window.electronAPI?.window?.captureScreens} onClick={async () => { setError(''); setBusy(true); try { setScreens(await window.electronAPI!.window.captureScreens!()); } catch { setError('无法截图，请在系统设置中允许屏幕录制，或改用图片导入'); } finally { setBusy(false); } }}><Camera size={15} />截取屏幕</button><span className="tr-muted text-xs">PNG / JPEG · 4 MB · 仅点击识别后上传所选区域</span></div>{screens.length > 0 && <div className="screen-picker">{screens.map(screen => <button key={screen.id} onClick={() => choose(screen.dataUrl)}><img src={screen.dataUrl} alt={screen.name} /><span>{screen.name}</span></button>)}<button className="tr-text-button" onClick={() => setScreens([])}>取消截图</button></div>}{preview && <><p className="tr-muted text-xs mt-4">拖动框选需要的区域；不框选时识别整张图片。</p><div className="image-crop" onPointerDown={e => { if (busy) return; const rect = e.currentTarget.getBoundingClientRect(); origin.current = { x: (e.clientX - rect.left) / rect.width, y: (e.clientY - rect.top) / rect.height }; setSelection(null); e.currentTarget.setPointerCapture(e.pointerId); }} onPointerMove={e => { if (!origin.current) return; const rect = e.currentTarget.getBoundingClientRect(); const x = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)); const y = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height)); setSelection({ x: Math.min(x, origin.current.x), y: Math.min(y, origin.current.y), width: Math.abs(x - origin.current.x), height: Math.abs(y - origin.current.y) }); }} onPointerUp={() => { origin.current = null; }} onPointerCancel={() => { origin.current = null; }}><img ref={photo} onLoad={e => { const img = e.currentTarget; if (!img.naturalWidth || img.naturalWidth * img.naturalHeight > 40_000_000) { setPreview(''); setError('图片像素过大，请缩小图片后再导入'); } else setImageReady(true); }} onError={() => { setImageReady(false); setPreview(''); setError('无法读取图片，请检查文件是否损坏'); }} src={preview} alt="待识别图片预览" draggable={false} />{selection && <div className="crop-selection" style={{ left: `${selection.x * 100}%`, top: `${selection.y * 100}%`, width: `${selection.width * 100}%`, height: `${selection.height * 100}%` }} />}</div><div className="tr-row mt-4"><button className="tr-button primary" disabled={busy || !imageReady} onClick={() => void recognize()}>{busy ? '正在识别…' : text ? '重新识别' : '识别文字'}</button><button className="tr-text-button" disabled={busy} onClick={() => { setPreview(''); setSelection(null); setText(''); }}>移除图片</button></div></>}{error && <p role="alert" className="tr-inline-error">{error}</p>}{text && <div className="mt-4"><label htmlFor="ocr-correction">校对识别结果</label>{confidence && <p className="tr-muted text-xs">部分文字识别置信度较低，请核对原图。</p>}<textarea id="ocr-correction" className="tool-textarea" maxLength={16000} value={text} onChange={e => setText(e.target.value)} /><button className="tr-button" disabled={!text.trim()} onClick={() => navigate('/text', { state: { sourceText: text } })}>翻译校对后的文字</button></div>}</section>;
}
