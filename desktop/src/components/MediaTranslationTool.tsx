import { useCallback, useEffect, useRef, useState } from 'react';
import { Download, FileAudio, LoaderCircle, Trash2, Upload } from 'lucide-react';
import { api } from '../api/client';
import { LANGUAGES } from '../features/translation/languages';
import { errorMessage } from '../features/translation/presentation';
import { useToast } from './Toast';
interface Job { id: string; title: string; output_text?: string; source_text?: string; details: { state: string; progress: number; message?: string; segments?: { source_text: string; translation_text?: string }[] }; }
const labels: Record<string, string> = { queued: '等待处理', preparing: '读取音轨', recognizing: '识别语音', translating: '翻译文字', done: '已完成', cancelled: '已停止', error: '未完成' };
const active = (job: Job) => !['done', 'error', 'cancelled'].includes(job.details.state);
export function MediaTranslationTool() {
  const [jobs, setJobs] = useState<Job[]>([]); const [file, setFile] = useState<File | null>(null); const [source, setSource] = useState('zh'); const [target, setTarget] = useState('en');
  const [busy, setBusy] = useState(false); const [error, setError] = useState(''); const [listError, setListError] = useState(''); const [loaded, setLoaded] = useState(false);
  const [page, setPage] = useState(0); const [more, setMore] = useState(false); const [preview, setPreview] = useState<Job | null>(null); const [reading, setReading] = useState('');
  const input = useRef<HTMLInputElement>(null); const controller = useRef<AbortController | null>(null); const generation = useRef(0); const readLock = useRef(false); const { confirm, toast } = useToast();
  const refresh = useCallback(async (signal?: AbortSignal) => {
    const version = ++generation.current;
    try { const data = await api.get<{ items: Job[]; has_more: boolean }>(`/api/workspace/media?compact=true&offset=${page * 30}`, true, { signal }); if (signal?.aborted || version !== generation.current) return; setJobs(data.items); setMore(data.has_more); setListError(''); setLoaded(true); }
    catch (e) { if (!signal?.aborted && version === generation.current) { setListError(errorMessage(e)); setLoaded(true); } }
  }, [page]);
  useEffect(() => { const abort = new AbortController(); let timer: ReturnType<typeof setTimeout>; setLoaded(false); const poll = async () => { await refresh(abort.signal); if (!abort.signal.aborted) timer = setTimeout(() => void poll(), document.hidden ? 15000 : 4000); }; void poll(); return () => { abort.abort(); ++generation.current; clearTimeout(timer); }; }, [refresh]);
  useEffect(() => () => controller.current?.abort(), []);
  const submit = async () => {
    if (!file || busy) return; setBusy(true); setError(''); const abort = new AbortController(); controller.current = abort;
    try { const form = new FormData(); form.append('file', file); form.append('source_language', source); form.append('target_language', target); await api.upload<Job>('/api/workspace/media', form, { timeoutMs: 120000, signal: abort.signal }); setFile(null); setPage(0); if (page === 0) await refresh(); toast('文件已提交，可继续使用其他翻译工具', 'success'); }
    catch (e) { if (!abort.signal.aborted) setError(errorMessage(e)); } finally { setBusy(false); controller.current = null; }
  };
  const read = async (job: Job, kind?: 'srt' | 'txt') => {
    if (readLock.current) return;
    if (!kind && preview?.id === job.id) { setPreview(null); return; }
    readLock.current = true; setReading(job.id); setError('');
    try {
      const full = preview?.id === job.id ? preview : await api.get<Job>(`/api/workspace/media/${job.id}`, true);
      if (!kind) { setPreview(full); return; }
      const text = kind === 'srt' ? full.output_text || '' : (full.details.segments || []).map(s => `${s.source_text}\n${s.translation_text || ''}`).join('\n\n');
      if (!text) throw new Error('文件结果为空，请刷新后重试');
      const name = `${job.title.replace(/\.[^.]+$/, '')}.双语.${kind}`;
      if (window.electronAPI?.fileConvert) { const saved = await window.electronAPI.fileConvert.saveFile(new TextEncoder().encode(text), name); if (saved) toast('文件已保存', 'success'); }
      else { const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' })); const a = document.createElement('a'); a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); }
    } catch (e) { setError(errorMessage(e)); } finally { readLock.current = false; setReading(''); }
  };
  return <section className="tr-card media-tool"><header className="tool-section-heading"><FileAudio size={20} /><div><h2>音视频翻译</h2><p>上传录音或视频，生成带时间轴的双语字幕。离开页面后任务继续。</p></div></header>
    <input hidden type="file" ref={input} accept=".wav,.mp3,.mp4,.m4a,.aac,.flac,.ogg,.webm,.mov" onChange={e => { const selected = e.target.files?.[0]; e.target.value = ''; if (!selected) return; setFile(null); if (selected.size > 0 && selected.size <= 100 * 1024 * 1024 && /\.(wav|mp3|mp4|m4a|aac|flac|ogg|webm|mov)$/i.test(selected.name)) { setFile(selected); setError(''); } else setError('请选择有效的音视频文件，大小不超过 100 MB'); }} />
    <div className="tr-row flex-wrap"><button className="tr-button media-file-picker" disabled={busy} title={file?.name} onClick={() => input.current?.click()}><Upload size={15} /><span>{file?.name || '选择音视频'}</span></button><span className="tr-muted text-xs">最多 20 分钟 / 100 MB · 源语言中英 · 文件临时处理后删除</span></div>
    <div className="tr-between mt-4"><div className="tr-row"><select aria-label="音视频原文语言" className="tr-select" disabled={busy} value={source} onChange={e => { setSource(e.target.value); if (target === e.target.value) setTarget(e.target.value === 'zh' ? 'en' : 'zh'); }}><option value="zh">中文</option><option value="en">英语</option></select><span>→</span><select aria-label="音视频译文语言" className="tr-select" disabled={busy} value={target} onChange={e => setTarget(e.target.value)}>{LANGUAGES.filter(l => l.code !== source).map(l => <option key={l.code} value={l.code}>{l.label}</option>)}</select></div><button className="tr-button primary" disabled={busy || !file || !loaded || jobs.some(active)} onClick={() => void submit()}>{busy ? '正在上传…' : '开始处理'}</button></div>
    {jobs.some(active) && <p className="tr-muted text-xs mt-3" role="status">已有文件正在处理，完成或停止后可以提交下一个。</p>}{error && <p role="alert" className="tr-inline-error">{error}</p>}
    {listError && <div role="alert" className="tr-inline-error"><span>任务状态暂未更新：{listError}</span><button className="tr-text-button" onClick={() => void refresh()}>重试</button></div>}
    <div className="media-jobs" aria-busy={!loaded}>{!loaded && <p role="status" className="tr-muted">正在读取文件任务…</p>}{jobs.map(job => <article key={job.id}><div className="tr-between"><div className="media-job-title"><strong>{job.title}</strong><span className="tr-muted text-xs tr-row">{active(job) && <LoaderCircle size={12} className="animate-spin" />}{labels[job.details.state] || job.details.state}</span></div><div className="tr-row">
      {active(job) ? <button className="tr-text-button" onClick={() => confirm('停止文件处理', '已提交到腾讯云的识别可能仍产生用量。停止后可重新选择文件重试。', async () => { await api.post(`/api/workspace/media/${job.id}/cancel`, {}, true); await refresh(); })}>停止</button> : job.details.state === 'done' ? <><button className="tr-text-button" disabled={!!reading} onClick={() => void read(job)}>{reading === job.id ? '读取中…' : preview?.id === job.id ? '收起' : '预览'}</button><button className="tr-button" disabled={!!reading} onClick={() => void read(job, 'srt')}><Download size={13} />SRT</button><button className="tr-text-button" disabled={!!reading} onClick={() => void read(job, 'txt')}>双语文本</button></> : <button className="tr-text-button" disabled={busy} onClick={() => input.current?.click()}>重新选择文件</button>}
      {!active(job) && <button className="tr-icon-button" title="删除文件任务" onClick={() => confirm('删除文件任务', '将删除本次识别文字和翻译结果。', async () => { await api.del(`/api/workspace/media/${job.id}`, true); setPreview(old => old?.id === job.id ? null : old); await refresh(); toast('文件任务已删除', 'success'); })}><Trash2 size={13} /></button>}</div></div>
      {active(job) && (job.details.state === 'recognizing' ? <progress aria-label={`${job.title} 正在识别`} /> : <progress aria-label={`${job.title} 处理进度`} value={job.details.progress} max={100} />)}{job.details.message && <p className="tr-muted text-xs mt-2">{job.details.message}</p>}{preview?.id === job.id && <pre className="subtitle-file-preview">{preview.output_text}</pre>}
    </article>)}</div>
    {(page > 0 || more) && <nav className="media-pagination" aria-label="文件任务翻页"><button className="tr-button" disabled={!page || !loaded} onClick={() => { setPage(p => p - 1); setPreview(null); }}>上一页</button><span className="tr-muted">第 {page + 1} 页</span><button className="tr-button" disabled={!more || !loaded} onClick={() => { setPage(p => p + 1); setPreview(null); }}>下一页</button></nav>}
  </section>;
}
