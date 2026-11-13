import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ArrowLeft, Download, Edit3, Search, Trash2 } from 'lucide-react';
import { exportSession, translationApi } from '../api/translation';
import type { TranslationSegment, TranslationSession, Source } from '../features/translation/types';
import { activeStatuses } from '../features/translation/types';
import { dateLabel, errorMessage, sourceName, stateLabels, timeLabel } from '../features/translation/presentation';
import { ErrorNotice, Loading, Modal } from '../features/translation/components/Primitives';
import RevisionModal from '../features/translation/components/RevisionModal';
import TranslationTimeline from '../features/translation/components/TranslationTimeline';
import { useLocalPreferences } from '../features/translation/local-preferences';
import { useToast } from '../components/Toast';
export default function TranslationDetailScreen() {
  const { sessionId = '' } = useParams(); const [params] = useSearchParams(); const focusSegment = params.get('segment'); const [editing, setEditing] = useState<TranslationSegment | null>(null); const navigate = useNavigate(); const { toast, confirm } = useToast();
  const [session, setSession] = useState<TranslationSession | null>(null); const [segments, setSegments] = useState<TranslationSegment[]>([]);
  const [error, setError] = useState(''); const [loading, setLoading] = useState(true); const [search, setSearch] = useState('');
  const [exportOpen, setExportOpen] = useState(false); const [renameOpen, setRenameOpen] = useState(false); const [name, setName] = useState(''); const [saving, setSaving] = useState(false);
  const alive = useRef(true); const requestVersion = useRef(0); const request = useRef<AbortController | null>(null);
  const [cursor, setCursor] = useState<string | null>(null); const [loadingMore, setLoadingMore] = useState(false); const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState(''); const loadedPages = useRef(1); const pollingStarted = useRef(0); const { preferences } = useLocalPreferences();
  const refresh = useCallback(async () => {
    request.current?.abort(); const controller = new AbortController(); request.current = controller;
    const version = ++requestVersion.current;
    const meta = await translationApi.get(sessionId); let next: string | null = null; const all: TranslationSegment[] = [];
    for (let i = 0; i < loadedPages.current || (!!focusSegment && !all.some(s => s.segment_id === focusSegment)); i++) {
      const page = await translationApi.segments(sessionId, next || undefined, query, controller.signal); all.push(...page.items); next = page.next_cursor;
      if (!next || !alive.current || version !== requestVersion.current) break;
    }
    if (alive.current && version === requestVersion.current) { setSession(meta); setSegments(all); setCursor(next); setError(''); }
    return all;
  }, [sessionId, query, focusSegment]);
  useEffect(() => { const timer = setTimeout(() => setQuery(search.trim()), 250); return () => clearTimeout(timer); }, [search]);
  useEffect(() => { setSession(null); setSegments([]); setSearch(''); setQuery(''); setLoading(true); }, [sessionId]);
  useEffect(() => {
    let cancelled = false; alive.current = true; loadedPages.current = 1; setSearching(true); setError(''); pollingStarted.current = Date.now();
    void refresh().catch(e => { if (!cancelled) setError(errorMessage(e)); }).finally(() => { if (!cancelled) { setLoading(false); setSearching(false); } });
    return () => { cancelled = true; alive.current = false; requestVersion.current++; request.current?.abort(); };
  }, [refresh]);
  const retry = async (segment: TranslationSegment) => {
    await translationApi.retry(sessionId, segment.segment_id); pollingStarted.current = Date.now();
    if (alive.current) setSegments(items => items.map(s => s.segment_id === segment.segment_id ? { ...s, translation_state: 'pending', translation_text: '', error_code: undefined } : s));
  };
  const pending = segments.some(s => s.asr_state === 'final' && ['pending', 'streaming'].includes(s.translation_state));
  useEffect(() => {
    if (!pending || searching) return;
    if (Date.now() - pollingStarted.current > 90_000) { setError('翻译仍未完成。可以稍后刷新记录，查看最终结果。'); return; }
    const timer = setTimeout(() => { void refresh().catch(e => setError(errorMessage(e))); }, 1500);
    return () => clearTimeout(timer);
  }, [pending, segments, searching, refresh]);
  const reload = () => { setError(''); setSearching(true); void refresh().catch(e => setError(errorMessage(e))).finally(() => { setLoading(false); setSearching(false); }); };
  const more = async () => {
    if (!cursor || loadingMore) return;
    const version = requestVersion.current; setLoadingMore(true);
    try { const page = await translationApi.segments(sessionId, cursor, query); if (alive.current && requestVersion.current === version) { setSegments(old => [...old, ...page.items]); setCursor(page.next_cursor); loadedPages.current++; } }
    catch (e) { if (alive.current) setError(errorMessage(e)); } finally { if (alive.current) setLoadingMore(false); }
  };
  useEffect(() => { if (!focusSegment || loading) return; const timer = setTimeout(() => { const element = document.getElementById(`segment-${focusSegment}`); element?.scrollIntoView({ block: 'center' }); element?.classList.add('linked-segment'); }, 50); return () => clearTimeout(timer); }, [focusSegment, loading, segments]);
  if (loading) return <Loading />;
  if (!session) return <div className="p-8"><ErrorNotice message={error || '记录不存在'} retry={reload} /><Link className="tr-button mt-4" to="/history">返回记录</Link></div>;
  const remove = () => confirm('删除这份记录', '原文、译文和关联数据将一并删除，此操作不可恢复。', async () => { await translationApi.delete(sessionId); navigate('/history'); toast('记录已删除', 'success'); });
  return <div className="tr-page"><header className="tr-page-heading"><div><Link to="/history" className="tr-text-button inline-flex items-center gap-1 mb-3"><ArrowLeft size={13} />所有翻译记录</Link><div className="tr-row"><h1>{session.title}</h1><button className="tr-icon-button" title="修改名称" onClick={() => { setName(session.title); setRenameOpen(true); }}><Edit3 size={14} /></button></div><p>{dateLabel(session.started_at || session.created_at)} · {timeLabel(session.duration_ms)} · {session.segment_count} 句 · {stateLabels[session.status] || session.status}</p></div><div className="tr-row"><button className="tr-button danger" onClick={remove} disabled={activeStatuses.has(session.status) && session.status !== 'preparing'}><Trash2 size={13} />删除</button><Link className="tr-button" to={`/text?operation=summary&session=${sessionId}`}>整理摘要</Link><Link className="tr-button" to={`/text?operation=terms&session=${sessionId}`}>提取术语</Link><button className="tr-button primary" onClick={() => setExportOpen(true)}><Download size={14} />导出记录</button></div></header>
    <div className="tr-workspace pb-6">{error && <div className="mb-3"><ErrorNotice message={error} retry={reload} /></div>}<div className="tr-page-toolbar"><label className="tr-search"><Search size={14} /><input placeholder="在完整记录中查找原文或译文" value={search} onChange={e => setSearch(e.target.value)} /></label><button className="tr-button" disabled={searching} onClick={reload}>刷新记录</button>{searching && <span className="tr-muted text-xs">正在查询完整记录…</span>}{cursor && <button className="tr-button" disabled={loadingMore || searching} onClick={() => void more()}>{loadingMore ? '加载中…' : '加载更多字幕'}</button>}<span className="tr-badge neutral">{session.error_count} 段未完成</span></div><div className="tr-card tr-timeline-card"><TranslationTimeline key={`${sessionId}:${query}`} segments={segments} followLatest={false} search={query} fontSize={preferences.fontSize} translationOnly={preferences.translationOnly} onRetry={retry} onEdit={!activeStatuses.has(session.status) ? setEditing : undefined} /></div></div>
    {editing && <RevisionModal segment={editing} onClose={() => setEditing(null)} onSaved={updated => { setSegments(old => old.map(s => s.segment_id === updated.segment_id ? updated : s)); setEditing(null); toast("修订已保存", "success"); }} />}
    {exportOpen && <ExportModal session={session} onClose={() => setExportOpen(false)} />}
    {renameOpen && <Modal title="修改会话名称" busy={saving} onClose={() => setRenameOpen(false)}><div className="tr-field"><label>会话名称</label><input autoFocus className="tr-input" value={name} maxLength={100} onChange={e => setName(e.target.value)} /></div><footer><button className="tr-button" disabled={saving} onClick={() => setRenameOpen(false)}>取消</button><button className="tr-button primary" disabled={saving || !name.trim()} onClick={async () => { setSaving(true); try { const result = await translationApi.rename(sessionId, name.trim()); setSession(result); setRenameOpen(false); toast('名称已更新', 'success'); } catch (e) { toast(errorMessage(e), 'error'); } finally { setSaving(false); } }}>保存</button></footer></Modal>}
  </div>;
}
function ExportModal({ session, onClose }: { session: TranslationSession; onClose: () => void }) {
  const [format, setFormat] = useState<'txt' | 'srt'>('txt'); const [source, setSource] = useState<Source>(session.tracks[0]?.source || 'system'); const [content, setContent] = useState<'source' | 'target' | 'bilingual'>('bilingual'); const [busy, setBusy] = useState(false); const [error, setError] = useState(''); const { toast } = useToast();
  return <Modal title="导出翻译记录" busy={busy} onClose={onClose}><div className="tr-field"><label>文件格式</label><select className="tr-select" value={format} onChange={e => setFormat(e.target.value as 'txt' | 'srt')}><option value="txt">TXT · 文本记录</option><option value="srt" disabled={!session.srt_ready}>SRT · 带时间轴字幕{!session.srt_ready ? '（时间轴尚未验证）' : ''}</option></select></div><div className="tr-field"><label>音轨</label><select className="tr-select" value={source} onChange={e => setSource(e.target.value as Source)}>{session.tracks.map(t => <option key={t.source} value={t.source}>{sourceName(t.source)}</option>)}</select></div><div className="tr-field"><label>导出内容</label><select className="tr-select" value={content} onChange={e => setContent(e.target.value as typeof content)}><option value="bilingual">原文 + 译文</option><option value="source">仅原文</option><option value="target">仅译文</option></select></div><p className="tr-muted text-xs leading-6">导出来自服务端保存的字幕段。双音轨分别导出，避免重叠字幕混在一起。</p>{error && <ErrorNotice message={error} />}<footer><button className="tr-button" disabled={busy} onClick={onClose}>取消</button><button className="tr-button primary" disabled={busy} onClick={async () => { setBusy(true); setError(''); try { const saved = await exportSession(session.session_id, session.title, format, source, content); if (saved) { toast('导出完成', 'success'); onClose(); } } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); } }}><Download size={13} />{busy ? '正在导出…' : '保存到本地'}</button></footer></Modal>;
}
