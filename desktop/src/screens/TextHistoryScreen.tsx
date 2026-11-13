import { useSearchCollection } from '../utils/useSearchCollection';
import { useState } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import { ArrowUpRight, Search, Trash2 } from 'lucide-react';
import { workspaceApi, operationLabels } from '../api/workspace';
import { dateLabel, languageName } from '../features/translation/presentation';
import { ErrorNotice, Loading } from '../features/translation/components/Primitives';
import { useToast } from '../components/Toast';
export default function TextHistoryScreen() {
  const [q, setQ] = useState('');
  const { items, setItems, loading, loadingMore, error, hasMore: more, loadMore, retry } = useSearchCollection(q, workspaceApi.records);
  const navigate = useNavigate(); const { toast, confirm } = useToast();

  return <div className="tr-page"><header className="tr-page-heading"><div><div className="tr-eyebrow">YOUR LIBRARY</div><h1>翻译记录</h1><p>已完成的翻译与整理，随时可以继续使用。</p></div></header><nav className="workspace-tabs"><NavLink to="/history" end>实时会话</NavLink><NavLink to="/history/text">文字与整理</NavLink></nav><div className="tr-list-panel"><label className="tr-search mb-5"><Search size={15} /><input placeholder="搜索原文或译文" maxLength={200} aria-label="搜索记录" value={q} onChange={e => setQ(e.target.value)} /></label><div className="tr-list-scroll" key={q} tabIndex={0} aria-label="文字记录列表">{error && <ErrorNotice message={error} retry={retry} />}{loading ? <Loading /> : items.length ? items.map(item => <article className="tr-card phrase-item mb-3" key={item.id}><div className="tr-between"><span className="tr-badge neutral">{operationLabels[item.operation]} · {languageName(item.source_language)} → {languageName(item.target_language)}</span><button className="tr-icon-button" title="删除记录" onClick={() => confirm('删除文字记录', '删除后无法恢复，已收藏的内容仍然保留。', async () => { await workspaceApi.deleteRecord(item.id); setItems(old => old.filter(r => r.id !== item.id)); toast('文字记录已删除', 'success'); })}><Trash2 size={14} /></button></div><button className="text-history-item" onClick={() => navigate(item.details.subtitle_format ? '/tools' : '/text', { state: item.details.subtitle_format ? { subtitleRecord: item } : { record: item } })}><strong>{item.title}</strong><p>{item.output_text.slice(0, 200)}</p><footer className="tr-between"><small>{dateLabel(item.created_at)}</small><ArrowUpRight size={15} /></footer></button></article>) : <div className="tr-empty"><h2>{q ? '没有匹配的记录' : '还没有文字翻译记录'}</h2><p>完成的翻译、摘要和词句解释会保存在这里。</p><button className="tr-button" onClick={() => navigate('/text')}>翻译一段文字</button></div>}{more && <button className="tr-button" disabled={loading || loadingMore} onClick={() => void loadMore()}>{loadingMore ? '加载中…' : '加载更多'}</button>}</div></div></div>;
}
