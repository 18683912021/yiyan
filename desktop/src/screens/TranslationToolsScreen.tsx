import { ImageTranslationTool } from '../components/ImageTranslationTool';
import { MediaTranslationTool } from '../components/MediaTranslationTool';
import { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { ArrowUpRight, BookOpen, Download, FileText, LoaderCircle, MessageSquareText, Square, Upload } from 'lucide-react';
import { workspaceApi, type TextRecord } from '../api/workspace';
import { useToast } from '../components/Toast';
import { ApiError } from '../api/client';
import { LANGUAGES } from '../features/translation/languages';
import type { Language } from '../features/translation/types';
import { errorMessage } from '../features/translation/presentation';
export default function TranslationToolsScreen() {
  const location = useLocation();
  const [file, setFile] = useState<{ name: string; text: string; format: 'srt' | 'vtt' } | null>(null);
  const [target, setTarget] = useState<Language>('zh'); const [output, setOutput] = useState(''); const [error, setError] = useState(''); const [busy, setBusy] = useState(false); const [done, setDone] = useState(false); const [progress, setProgress] = useState('');
  const { toast } = useToast(); const loadVersion = useRef(0);
  const controller = useRef<AbortController | null>(null); const input = useRef<HTMLInputElement>(null);
  useEffect(() => () => controller.current?.abort(), []);
  useEffect(() => { const saved = (location.state as { subtitleRecord?: TextRecord } | null)?.subtitleRecord; if (saved?.details.subtitle_format) { setFile({ name: `翻译记录.${saved.details.subtitle_format}`, text: saved.source_text, format: saved.details.subtitle_format }); setTarget(saved.target_language); setOutput(saved.output_text); setDone(true); setProgress('已打开保存的字幕，可直接导出'); } }, [location.key, location.state]);
  const load = async (picked?: File) => {
    if (!picked || busy) return;
    const version = ++loadVersion.current; setFile(null); setError(''); setOutput(''); setDone(false); setProgress('');
    const extension = picked.name.split('.').at(-1)?.toLowerCase();
    if (!['srt', 'vtt'].includes(extension || '') || picked.size > 64000) { setError('请选择不超过 64 KB 的 UTF-8 SRT 或 VTT 文件'); return; }
    let text: string;
    try { text = await picked.text(); } catch { if (version === loadVersion.current) setError('文件读取失败，请重新选择'); return; }
    if (version !== loadVersion.current) return;
    if (text.length > 16000 || text.includes('\uFFFD')) { setError('支持 16,000 字符以内的 UTF-8 字幕，请检查编码或拆分文件'); return; }
    setFile({ name: picked.name, text, format: extension as 'srt' | 'vtt' }); setProgress('文件已就绪，最多支持 200 条字幕');
  };
  const run = async () => {
    if (!file || busy) return;
    const abort = new AbortController(); controller.current = abort; setBusy(true); setOutput(''); setDone(false); setError(''); setProgress('正在读取字幕…');
    try { await workspaceApi.run({ text: file.text, source_language: 'auto', target_language: target, operation: 'translate', subtitle_format: file.format }, event => {
      if (event.type === 'delta') setOutput(old => old + String(event.text));
      if (event.type === 'progress') setProgress(`已处理 ${event.completed} / ${event.total} 段`);
      if (event.type === 'done') { setDone(true); setProgress('翻译完成 · 时间轴保持不变'); }
    }, abort.signal); } catch (e) { if (e instanceof ApiError && e.code === 'REQUEST_CANCELLED') setProgress('已停止，可重新开始'); else setError(errorMessage(e)); } finally { controller.current = null; setBusy(false); }
  };
  const download = async () => {
    if (!file || !done) return;
    const name = file.name.replace(/\.(srt|vtt)$/i, `.${target}.${file.format}`);
    try { if (window.electronAPI?.fileConvert.saveFile) { const saved = await window.electronAPI.fileConvert.saveFile(new TextEncoder().encode(output), name); if (saved) toast('字幕文件已保存', 'success'); }
      else { const url = URL.createObjectURL(new Blob([output], { type: 'text/plain;charset=utf-8' })); const a = document.createElement('a'); a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); }
    } catch (e) { setError(errorMessage(e)); }
  };
  return <div className="tr-page"><header className="tr-page-heading"><div><div className="tr-eyebrow">SMALL TOOLS / EVERYDAY WORK</div><h1>翻译工具</h1><p>把已有内容，变成更容易理解和使用的材料。</p></div></header><div className="tr-page-scroll pt-0"><div className="tools-links"><button disabled={!window.electronAPI?.window?.openQuick} onClick={() => void window.electronAPI?.window?.openQuick?.()}><MessageSquareText size={19} /><strong>快捷翻译窗口</strong><span>Ctrl / ⌘ + Shift + Y · 桌面应用可用</span><ArrowUpRight size={15} /></button><Link to="/text?operation=explain"><MessageSquareText size={19} /><strong>词句解释</strong><span>理解含义、语气与使用场景</span><ArrowUpRight size={15} /></Link><Link to="/text?operation=terms"><BookOpen size={19} /><strong>提取术语</strong><span>从原文整理专业词汇</span><ArrowUpRight size={15} /></Link></div><ImageTranslationTool /><MediaTranslationTool /><section className="tr-card subtitle-file-tool"><header><FileText size={20} /><div><h2>字幕文件翻译</h2><p>保留 SRT / VTT 时间轴，生成另一个语言版本。</p></div></header><input hidden ref={input} type="file" accept=".srt,.vtt" onChange={e => { void load(e.target.files?.[0]); e.target.value = ''; }} /><button className="subtitle-dropzone" disabled={busy} onClick={() => input.current?.click()} onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); void load(e.dataTransfer.files[0]); }}><Upload size={24} /><strong>{file?.name || '选择或拖入字幕文件'}</strong><span>UTF-8 · 最多 200 条字幕 / 16,000 字符</span></button><div className="tr-between mt-5"><label className="tr-row">翻译为<select aria-label="字幕目标语言" className="tr-select" disabled={busy} value={target} onChange={e => { setTarget(e.target.value as Language); setOutput(''); setDone(false); setProgress(file ? '目标语言已修改，请重新翻译' : ''); }}>{LANGUAGES.map(l => <option key={l.code} value={l.code}>{l.label}</option>)}</select></label><div className="tr-row">{done && <button className="tr-button" onClick={() => void download()}><Download size={14} />保存字幕</button>}{busy ? <button className="tr-button" onClick={() => controller.current?.abort()}><Square size={13} />停止</button> : <button className="tr-button primary" disabled={!file} onClick={() => void run()}>翻译字幕</button>}</div></div>{progress && <p role="status" className="tr-row tr-muted text-xs mt-4">{busy && <LoaderCircle size={13} className="animate-spin" />}{progress}</p>}{error && <div className="tr-inline-error" role="alert">{error}</div>}{output && <pre className="subtitle-file-preview">{output}</pre>}</section></div></div>;
}
