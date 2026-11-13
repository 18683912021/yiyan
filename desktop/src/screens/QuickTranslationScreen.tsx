import { copyText } from '../utils/clipboard';
import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Copy, LoaderCircle, Square } from 'lucide-react';
import { workspaceApi } from '../api/workspace';
import { BrandMark } from '../components/Brand';
import { useDarkMode } from '../theme/tokens';
import { LANGUAGES } from '../features/translation/languages';
import type { Language } from '../features/translation/types';
import { errorMessage } from '../features/translation/presentation';
import { getToken } from '../utils/token';
export default function QuickTranslationScreen() {
  useDarkMode(); const [text, setText] = useState(''); const [output, setOutput] = useState(''); const [language, setLanguage] = useState<Language>('zh');
  const [busy, setBusy] = useState(false); const [message, setMessage] = useState(''); const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const starting = useRef(false);
  const run = async () => {
    if (busy || starting.current || !text.trim()) return;
    starting.current = true;
    try { if (!await getToken()) { setMessage('请先在主窗口登录'); starting.current = false; return; } } catch { setMessage('无法读取登录信息，请打开工作台重新登录'); starting.current = false; return; }
    const abort = new AbortController(); controller.current = abort; setBusy(true); setOutput(''); setMessage('正在翻译…');
    try { await workspaceApi.run({ text, source_language: 'auto', target_language: language }, event => { if (event.type === 'delta') setOutput(old => old + String(event.text)); if (event.type === 'done') setMessage('已保存到文字翻译记录'); }, abort.signal); }
    catch (e) { setMessage(errorMessage(e)); } finally { controller.current = null; starting.current = false; setBusy(false); }
  };
  return <div className="tr-app"><main className="quick-translator"><header><BrandMark size={27} /><strong>快捷翻译</strong><span className="flex-1" /><button className="tr-text-button" onClick={() => void window.quickAPI?.showMain()}>打开工作台 <ArrowUpRight size={13} /></button></header><div className="tr-between mb-3"><span className="tr-muted text-xs">自动检测语言</span><select aria-label="快捷翻译目标语言" className="tr-select" disabled={busy} value={language} onChange={e => { setLanguage(e.target.value as Language); setOutput(''); setMessage(''); }}>{LANGUAGES.map(l => <option value={l.code} key={l.code}>{l.label}</option>)}</select></div><textarea autoFocus aria-label="快捷翻译原文" placeholder="粘贴文字，按 Ctrl / ⌘ + Enter 翻译" maxLength={5000} disabled={busy} value={text} onChange={e => { setText(e.target.value); setOutput(''); setMessage(''); }} onKeyDown={e => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); void run(); } }} /><section className="quick-result" aria-label="快捷翻译结果">{output || <span className="tr-muted">译文将显示在这里</span>}</section><footer><span role="status" className="tr-muted text-xs">{message || `${text.length} / 5,000`}</span><span className="flex-1" /><button className="tr-icon-button" title="复制译文" disabled={!output} onClick={() => void copyText(output).then(() => setMessage('已复制')).catch(() => setMessage('复制失败，请选择文字复制'))}><Copy size={15} /></button>{busy ? <button className="tr-button" onClick={() => controller.current?.abort()}><Square size={12} />停止</button> : <button className="tr-button primary" disabled={!text.trim()} onClick={() => void run()}>{busy && <LoaderCircle size={13} />}翻译</button>}</footer></main></div>;
}
