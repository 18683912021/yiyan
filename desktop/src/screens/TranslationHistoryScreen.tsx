import { LANGUAGES } from '../features/translation/languages';
import { useCallback, useEffect, useRef, useState } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import { ArrowUpRight, Clock3, FileText, Search } from 'lucide-react';
import { translationApi } from '../api/translation';
import type { TranslationSession } from '../features/translation/types';
import { dateLabel, errorMessage, languageName, stateLabels, timeLabel } from '../features/translation/presentation';
import { EmptyState, ErrorNotice, Loading } from '../features/translation/components/Primitives';
export default function TranslationHistoryScreen() {
  const [sessions, setSessions] = useState<TranslationSession[]>([]); const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true); const [error, setError] = useState('');
  const [query, setQuery] = useState(''); const [language, setLanguage] = useState(''); const [date, setDate] = useState('');
  const navigate = useNavigate();
  const requestVersion = useRef(0);
  useEffect(() => () => { requestVersion.current++; }, []);
  const load = useCallback(async (next?: string) => {
    const version = ++requestVersion.current;
    setLoading(true); setError('');
    try { const result = await translationApi.list({ ...(query.trim() ? { q: query.trim() } : {}), ...(language ? { source_language: language } : {}), ...(date ? { date_from: date } : {}), ...(next ? { cursor: next } : {}) }); if (version !== requestVersion.current) return; setSessions(old => next ? [...old, ...result.items.filter(row => !old.some(item => item.session_id === row.session_id))] : result.items); setCursor(result.next_cursor); }
    catch (e) { if (version === requestVersion.current) setError(errorMessage(e)); } finally { if (version === requestVersion.current) setLoading(false); }
  }, [query, language, date]);
  useEffect(() => { setSessions([]); setCursor(null); setLoading(true); setError(''); const timer = setTimeout(() => void load(), 250); return () => { clearTimeout(timer); requestVersion.current++; }; }, [load]);
  return <div className="tr-page"><header className="tr-page-heading"><div><div className="tr-eyebrow">YOUR LIBRARY</div><h1>翻译记录</h1><p>保存的原文和译文，随时回看、搜索与导出。</p></div><span className="tr-badge neutral"><FileText size={12} />翻译记录</span></header>
    <nav className="workspace-tabs"><NavLink to="/history" end>实时会话</NavLink><NavLink to="/history/text">文字与整理</NavLink></nav><div className="tr-list-panel"><div className="tr-page-toolbar"><label className="tr-search"><Search size={15} /><input placeholder="搜索会话名称、原文或译文" maxLength={200} aria-label="搜索会话" value={query} onChange={e => setQuery(e.target.value)} /></label><select aria-label="源语言筛选" className="tr-select" value={language} onChange={e => setLanguage(e.target.value)}><option value="">全部语言</option>{LANGUAGES.map(l => <option key={l.code} value={l.code}>{l.label}来源</option>)}</select><input aria-label="起始日期" title="起始日期" className="tr-input" type="date" value={date} onChange={e => setDate(e.target.value)} /></div>
      <div className="tr-list-scroll" key={`${query}:${language}:${date}`} tabIndex={0} aria-label="会话列表">{error && <div className="mb-4"><ErrorNotice message={error} retry={() => void load()} /></div>}
      {loading && !sessions.length ? <Loading /> : !sessions.length ? <div className="tr-card"><EmptyState icon={<FileText size={25} />} title={query || language || date ? '没有匹配的记录' : '你的第一份翻译记录，从这里开始'} description={query || language || date ? '调整关键词、语言或日期后再试。' : '完成一次实时翻译后，原文与译文会自动保存到这里。'} action={query || language || date ? <button className="tr-button" onClick={() => { setQuery(''); setLanguage(''); setDate(''); }}>清除筛选</button> : <button className="tr-button primary" onClick={() => navigate('/translate')}>开始一次翻译</button>} /></div> : <><div className="tr-record-grid">{sessions.map(session => <button className="tr-card tr-record" key={session.session_id} onClick={() => navigate(`/history/${session.session_id}`)}><div className="tr-between"><span className="tr-badge"><FileText size={12} />{session.tracks.length > 1 ? '双向交流' : '单向听译'}</span><ArrowUpRight size={17} className="tr-muted" /></div><h3>{session.title || '未命名会话'}</h3><p>{session.tracks.map(t => `${languageName(t.source_language)} → ${languageName(t.target_language)}`).join(' / ')}</p><footer><span>{dateLabel(session.started_at || session.created_at)}</span><span className="inline-flex items-center gap-1"><Clock3 size={11} />{timeLabel(session.duration_ms)} · {session.segment_count} 句</span><span>{stateLabels[session.status] || session.status}</span></footer></button>)}</div>{cursor && <div className="text-center mt-6"><button className="tr-button" disabled={loading} onClick={() => void load(cursor)}>{loading ? '加载中…' : '加载更多记录'}</button></div>}</>}
    </div></div></div>;
}
