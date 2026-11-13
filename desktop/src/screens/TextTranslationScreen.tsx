import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { ArrowRightLeft, ArrowUpRight, BookOpen, Check, Copy, History, LoaderCircle, Square, Star, Trash2 } from 'lucide-react';
import { workspaceApi, operationLabels, type TextOperation, type TextRecord } from '../api/workspace';
import { glossaryApi } from '../api/translation';
import { ApiError } from '../api/client';
import { LANGUAGES } from '../features/translation/languages';
import { dateLabel, errorMessage } from '../features/translation/presentation';
import type { Glossary, Language } from '../features/translation/types';
import { useToast } from '../components/Toast';
import { getProfile } from '../utils/token';
import { Drawer } from '../features/translation/components/Primitives';
import { copyText } from '../utils/clipboard';

export default function TextTranslationScreen() {
  const [params] = useSearchParams(); const location = useLocation();
  const incomingRecord = (location.state as { record?: TextRecord } | null)?.record;
  const sessionId = params.get('session') || incomingRecord?.details.session_id || null; const initialOperation = params.get('operation');
  const [draftReady, setDraftReady] = useState(false); const [resultFresh, setResultFresh] = useState(false); const [resultOperation, setResultOperation] = useState<TextOperation>('translate'); const [saving, setSaving] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false); const [historyError, setHistoryError] = useState('');
  const [source, setSource] = useState(''); const [output, setOutput] = useState(''); const [baseline, setBaseline] = useState('');
  const [sourceLanguage, setSourceLanguage] = useState('auto'); const [target, setTarget] = useState<Language>('zh');
  const [operation, setOperation] = useState<TextOperation>(initialOperation && initialOperation in operationLabels ? initialOperation as TextOperation : 'translate');
  const [glossaries, setGlossaries] = useState<Glossary[]>([]); const [glossaryId, setGlossaryId] = useState('');
  const [busy, setBusy] = useState(false); const [error, setError] = useState(''); const [status, setStatus] = useState('');
  const [record, setRecord] = useState<TextRecord | null>(null); const [history, setHistory] = useState<TextRecord[]>([]); const [historyOpen, setHistoryOpen] = useState(false);
  const [draftKey, setDraftKey] = useState(''); const [compare, setCompare] = useState(false); const [savedTerms, setSavedTerms] = useState<number[]>([]);
  const controller = useRef<AbortController | null>(null); const { toast, confirm } = useToast();
  useEffect(() => {
    let alive = true; setDraftReady(false); setDraftKey(''); setBusy(false); setError(''); setStatus(''); setBaseline(''); setSavedTerms([]); setRecord(null); setResultFresh(false);
    setOperation(initialOperation && initialOperation in operationLabels ? initialOperation as TextOperation : 'translate');
    void getProfile().then(profile => {
      if (!alive) return;
      const key = profile ? `translation-draft:${profile.email}` : '';
      const incoming = (location.state as { record?: TextRecord } | null)?.record;
      if (incoming) { setSource(incoming.source_text); setOutput(incoming.output_text); setSourceLanguage(incoming.source_language); setTarget(incoming.target_language); setOperation(incoming.operation); setRecord(incoming); setResultOperation(incoming.operation); setResultFresh(true); }
      else if ((location.state as { sourceText?: string })?.sourceText) { setSource((location.state as { sourceText: string }).sourceText); setOutput(''); setRecord(null); }
      else if (!sessionId && key) {
        try { const draft = JSON.parse(localStorage.getItem(key) || '{}'); setSource(draft.source || ''); setOutput(draft.output || ''); setSourceLanguage(draft.sourceLanguage || 'auto'); setTarget(draft.target || (location.state as { target?: Language })?.target || 'zh'); setResultOperation(draft.operation && draft.operation in operationLabels ? draft.operation : 'translate'); setResultFresh(draft.complete === true); setStatus(draft.output ? (draft.complete ? '已恢复本机译文' : '已恢复未完成的内容，请重新翻译') : ''); } catch { /* Invalid old drafts do not block editing. */ }
      }
      setDraftKey(key); setDraftReady(true);
    }).catch(() => { if (alive) { setDraftReady(true); setStatus('本机草稿暂不可用，请复制保留文字'); } });
    void glossaryApi.list().then(data => { if (alive) setGlossaries(data.items); }).catch(e => { if (alive) setError(errorMessage(e)); });
    return () => { alive = false; controller.current?.abort(); controller.current = null; };
  }, [sessionId, location.key, initialOperation, location.state]);
  useEffect(() => {
    if (!draftReady || !draftKey || sessionId) return;
    // Write on each edit: navigation or window close must not outrun a debounce.
    try { localStorage.setItem(draftKey, JSON.stringify({ source, output, sourceLanguage, target, operation: resultOperation, complete: resultFresh })); }
    catch { setStatus('本机草稿空间不足，请复制保存'); }
  }, [draftReady, draftKey, source, output, sourceLanguage, target, resultOperation, resultFresh, sessionId]);
  const invalidate = () => { setResultFresh(false); setRecord(null); setSavedTerms([]); setBaseline(''); setCompare(false); setStatus(output ? '设置或原文已改变，请重新翻译' : '草稿在本机自动保存'); };
  const copy = async (text: string) => { try { await copyText(text); toast('已复制', 'success'); } catch { toast('复制失败，请选择文字后复制', 'error'); } };
  const openHistory = async () => { setHistoryOpen(true); setHistoryLoading(true); setHistoryError(''); try { setHistory((await workspaceApi.records()).items); } catch (e) { setHistoryError(errorMessage(e)); } finally { setHistoryLoading(false); } };
  const run = async (next = operation) => {
    if (busy || !draftReady || (!source.trim() && !sessionId)) return;
    setResultFresh(false); setResultOperation(next);
    setError(''); setOperation(next); setSavedTerms([]); setRecord(null); setStatus('正在处理…');
    if (next !== 'translate' && output && record?.operation === 'translate') setBaseline(output);
    if (next === 'translate') { setBaseline(''); setCompare(false); }
    const abort = new AbortController(); controller.current = abort; setBusy(true); setOutput('');
    try {
      await workspaceApi.run({ text: source, source_language: sourceLanguage, target_language: target, operation: next,
        ...(glossaryId ? { glossary_id: glossaryId } : {}), ...(sessionId ? { session_id: sessionId } : {}) }, event => {
        if (controller.current !== abort) return;
        if (event.type === 'delta') setOutput(value => value + String(event.text));
        if (event.type === 'progress') setStatus(`已处理 ${event.completed} / ${event.total} 段`);
        if (event.type === 'done') { const saved = event.record as unknown as TextRecord; setRecord(saved); if (sessionId) setSource(saved.source_text); setResultFresh(true); setStatus('已保存到翻译记录'); }
      }, abort.signal);
    } catch (e) { if (controller.current !== abort) return; if (e instanceof ApiError && e.code === 'REQUEST_CANCELLED') setStatus('已停止 · 当前内容未完整保存'); else { setError(errorMessage(e)); setStatus('未完成'); } }
    finally { if (controller.current === abort) { controller.current = null; setBusy(false); } }
  };
  const save = async () => { if (saving || !resultFresh) return; setSaving(true); try { await workspaceApi.savePhrase({ source_text: source, translation_text: output, source_language: sourceLanguage, target_language: target, note: '' }); toast('已加入收藏', 'success'); } catch (e) { toast(errorMessage(e), 'error'); } finally { setSaving(false); } };
  return <div className="tr-page text-workbench" onKeyDown={e => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !e.nativeEvent.isComposing && !(e.target as HTMLElement).closest('[role="dialog"]')) { e.preventDefault(); void run(); } }}>
    <header className="tr-page-heading"><div><div className="tr-eyebrow">WORKSPACE / TEXT</div><h1>{sessionId ? operationLabels[operation] : '文字翻译'}</h1><p>{sessionId ? '整理已有字幕，结果可回到原句核对。' : '读懂一段文字，也找到合适的表达。'}</p></div><button className="tr-button" onClick={() => void openHistory()}><History size={15} />最近翻译</button></header>
    <div className="text-workspace-body">
      <div className="text-language-bar"><select aria-label="原文语言" disabled={busy} className="tr-select" value={sourceLanguage} onChange={e => { setSourceLanguage(e.target.value); invalidate(); }}><option value="auto">自动检测语言</option>{LANGUAGES.map(l => <option key={l.code} value={l.code}>{l.label}</option>)}</select><button aria-label="交换语言" title="交换语言" className="tr-icon-button" disabled={busy || sourceLanguage === 'auto' || !!sessionId} onClick={() => { setSourceLanguage(target); setTarget(sourceLanguage as Language); if (output && resultFresh) setSource(output); setOutput(''); invalidate(); }}><ArrowRightLeft size={16} /></button><select aria-label="译文语言" disabled={busy} className="tr-select" value={target} onChange={e => { setTarget(e.target.value as Language); invalidate(); }}>{LANGUAGES.map(l => <option key={l.code} value={l.code}>{l.label}</option>)}</select><span className="flex-1" /><BookOpen size={14} className="tr-muted" /><select aria-label="使用术语表" className="tr-select text-glossary-select" disabled={busy} value={glossaryId} onChange={e => setGlossaryId(e.target.value)}><option value="">不使用术语表</option>{glossaries.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}</select></div>
      {sessionId && <div className="tr-notice"><span>将整理这份会话的已定稿原文。</span><Link to={`/history/${sessionId}`} className="tr-text-button">查看原始记录 <ArrowUpRight size={12} /></Link></div>}
      <div className="text-editor-grid"><section className="text-editor-pane"><div className="text-pane-label"><span>原文</span><button className="tr-icon-button" title="清空原文" disabled={busy || !source || !!sessionId} onClick={() => confirm('清空当前文字', '原文与当前译文将被清空，已保存的历史记录仍可查看。', () => { setSource(''); setOutput(''); setRecord(null); setResultFresh(false); setBaseline(''); setError(''); setStatus(''); })}><Trash2 size={14} /></button></div><textarea aria-label="待翻译文字" placeholder={sessionId ? '点击下方按钮，从完整会话读取字幕并整理。' : '输入或粘贴需要翻译的文字…'} value={source} readOnly={busy || !draftReady || !!sessionId} maxLength={16000} onChange={e => { setSource(e.target.value); invalidate(); }} /><footer><span>{source.length.toLocaleString()} / {sessionId ? '会话原文' : '16,000'}</span><button className="tr-text-button" disabled={!source} onClick={() => void copy(source)}>复制原文</button></footer></section>
      <section className="text-editor-pane target"><div className="text-pane-label"><span>{operationLabels[resultOperation]}结果</span>{busy && <LoaderCircle size={14} className="animate-spin" />}{record && <Check size={14} />}</div><div className="text-output" data-stale={!!output && !resultFresh && !busy || undefined}>{output || <div className="text-output-placeholder"><span>译文会显示在这里</span><small>保留段落结构，支持个人术语。</small></div>}</div><footer><span role="status">{busy ? '正在生成' : status || '等待输入'}</span><div className="tr-row"><button className="tr-icon-button" title="收藏当前内容" disabled={!output || busy || !source || !resultFresh || saving} onClick={() => void save()}><Star size={15} /></button><button className="tr-icon-button" title="复制译文" disabled={!output} onClick={() => void copy(output)}><Copy size={15} /></button><button className="tr-text-button" disabled={!output || !resultFresh} onClick={() => void copy(`${source}\n\n${output}`)}>复制双语</button></div></footer></section></div>
      {error && <div role="alert" className="tr-inline-error">{error}<button className="tr-text-button" disabled={busy} onClick={() => void run()}>重试</button></div>}
      <div className="text-actions"><div className="tr-row flex-wrap">{(['translate', 'natural', 'formal', 'concise', 'explain', 'terms'] as TextOperation[]).map(value => <button key={value} aria-pressed={operation === value} disabled={busy || !!sessionId} className={`text-style-option ${operation === value ? 'active' : ''}`} onClick={() => setOperation(value)}>{operationLabels[value]}</button>)}</div>{busy ? <button className="tr-button" onClick={() => controller.current?.abort()}><Square size={13} />停止</button> : <button className="tr-button primary large" disabled={!draftReady || (!source.trim() && !sessionId)} title="Ctrl / ⌘ + Enter" onClick={() => void run()}>{operationLabels[operation]} <ArrowUpRight size={15} /></button>}</div>
      <p className="text-shortcut-hint">Ctrl / ⌘ + Enter 翻译 · 离开页面会停止生成，原文草稿保留</p>
      <div className="text-supplements">
      {source.length > 2400 && <p className="tr-muted text-xs">长文本将分段处理，所有段落完成后保存记录。</p>}
      {baseline && <section className="text-comparison"><button className="tr-text-button" onClick={() => setCompare(!compare)}>{compare ? '收起' : '查看'}上一次忠实译文</button>{compare && <p>{baseline}</p>}</section>}
      {record?.details.terms && <section className="text-terms"><h2>术语候选 <small>选择顶部术语表后，逐项确认加入</small></h2>{record.details.terms.map((term, index) => <div key={index} className="tr-setting-row"><div><strong>{term.source_term}</strong><span> → {term.target_term}</span><p>{term.note}</p></div><button className="tr-button" disabled={!glossaryId || sourceLanguage === 'auto' || savedTerms.includes(index)} onClick={async () => { try { await glossaryApi.addEntry(glossaryId, { ...term, source_language: sourceLanguage as Language, target_language: target }); setSavedTerms(old => [...old, index]); } catch (e) { toast(errorMessage(e), 'error'); } }}>{savedTerms.includes(index) ? '已加入' : '加入术语表'}</button></div>)}</section>}
      {!!record?.details.sources?.length && <details className="text-sources"><summary>核对引用原句（{record.details.sources.length}）</summary>{record.details.sources.map((s, i) => <Link key={s.segment_id} to={`/history/${s.session_id}?segment=${s.segment_id}`}>[{i + 1}] {s.source_text}</Link>)}</details>}
      </div>
    </div>
    {historyOpen && <Drawer title="最近翻译" onClose={() => setHistoryOpen(false)}>{historyLoading ? <p role="status" className="tr-muted">正在加载记录…</p> : historyError ? <div role="alert"><p>{historyError}</p><button className="tr-button" onClick={() => void openHistory()}>重试</button></div> : history.length ? history.map(item => <button className="text-history-item" disabled={busy || !!sessionId} key={item.id} onClick={() => { setSource(item.source_text); setOutput(item.output_text); setSourceLanguage(item.source_language); setTarget(item.target_language); setOperation(item.operation); setRecord(item); setResultOperation(item.operation); setResultFresh(true); setBaseline(''); setStatus('已打开历史记录'); setHistoryOpen(false); }}><small>{operationLabels[item.operation]} · {dateLabel(item.created_at)}</small><strong>{item.title}</strong><p>{item.output_text.slice(0, 110)}</p></button>) : <p className="tr-muted">完成一次文字翻译后，记录会出现在这里。</p>}</Drawer>}
  </div>;
}
