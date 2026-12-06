import { useEffect, useRef, useState } from 'react';
import { ArrowDown, Copy, Star, Edit3, LoaderCircle, RefreshCw, Volume2, Mic } from 'lucide-react';
import type { TranslationSegment } from '../types';
import { languageName, sourceName, timeLabel, errorMessage, segmentErrorLabel, canRetrySegment } from '../presentation';
import { subtitleTranslation } from '../../../../electron/translation/subtitle-projection';
import { workspaceApi } from '../../../api/workspace';
import { useToast } from '../../../components/Toast';
export default function TranslationTimeline({ segments, translationOnly = false, fontSize = 15, onRetry, onEdit, search = '', followLatest = true }: { segments: TranslationSegment[]; translationOnly?: boolean; fontSize?: number; onRetry?: (segment: TranslationSegment) => Promise<void>; onEdit?: (segment: TranslationSegment) => void; search?: string; followLatest?: boolean }) {
  const scroll = useRef<HTMLDivElement>(null);
  const following = useRef(followLatest);
  const [visibleLimit, setVisibleLimit] = useState(200);
  const [unseen, setUnseen] = useState(0);
  const [retrying, setRetrying] = useState<string | null>(null);
  const lastSegment = useRef(segments.at(-1)?.segment_id);
  const { toast } = useToast();
  useEffect(() => {
    if (following.current) { scroll.current?.scrollTo({ top: scroll.current.scrollHeight }); setUnseen(0); }
    else if (followLatest && segments.at(-1)?.segment_id !== lastSegment.current) { const previous = segments.findIndex(s => s.segment_id === lastSegment.current); setUnseen(n => n + (previous < 0 ? 1 : segments.length - previous - 1)); }
    lastSegment.current = segments.at(-1)?.segment_id;
  }, [segments, followLatest]);
  const copy = async (text: string) => { try { await navigator.clipboard.writeText(text); toast('已复制', 'success'); } catch { toast('复制失败，可直接选择文字复制', 'error'); } };
  const matches = search ? segments.filter(s => `${s.source_text} ${s.translation_text}`.toLowerCase().includes(search.toLowerCase())) : segments;
  const shown = followLatest ? matches.slice(-visibleLimit) : matches;
  return <div className={`tr-timeline-card ${translationOnly ? 'tr-translation-only' : ''}`}>
    <div className="tr-timeline-head"><span>原文 · SOURCE</span><span>译文 · TRANSLATION</span></div>
    <div className="tr-timeline-scroll" ref={scroll} onScroll={() => { const el = scroll.current; if (el) { following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 90; if (following.current) setUnseen(0); } }}>
      {followLatest && matches.length > visibleLimit && <div className="text-center py-3"><button className="tr-button" onClick={() => { following.current = false; setVisibleLimit(n => n + 200); }}>显示更早的 200 句</button></div>}
      {shown.map(segment => {
        const target = subtitleTranslation(segment);
        const preview = target !== segment.translation_text;
        return <article id={`segment-${segment.segment_id}`} key={segment.segment_id} className={`tr-segment ${segment.asr_state === 'partial' ? 'partial' : ''}`}>
        <div className="tr-segment-meta"><time>{timeLabel(segment.start_ms)}</time><span>·</span>{segment.source === 'mic' ? <Mic size={11} /> : <Volume2 size={11} />}<span>{sourceName(segment.source)}</span><span>{languageName(segment.source_language)} → {languageName(segment.target_language)}</span>
          {(preview || segment.asr_state === 'partial') && <span className="tr-badge neutral">{preview ? '同传预览' : '识别中'}</span>}
          {segment.asr_state === 'interrupted' && <span className="tr-badge warning">识别已中断</span>}
          <div className="tr-segment-actions"><button className="tr-icon-button" title="收藏这一句" disabled={segment.asr_state !== 'final'} onClick={() => void workspaceApi.savePhrase({ source_text: segment.source_text, translation_text: segment.translation_text, source_language: segment.source_language, target_language: segment.target_language, session_id: segment.session_id, segment_id: segment.segment_id, note: '' }).then(() => toast('已收藏，可在收藏中添加备注', 'success')).catch(e => toast(errorMessage(e), 'error'))}><Star size={12} /></button>{onEdit && <button className="tr-icon-button" title="修订这一句" onClick={() => onEdit(segment)}><Edit3 size={12} /></button>}<button className="tr-icon-button" title="复制原文" aria-label="复制原文" onClick={() => void copy(segment.source_text)}><Copy size={12} /></button><button className="tr-icon-button" title="复制译文" aria-label="复制译文" disabled={!target} onClick={() => void copy(target)}><Copy size={12} /></button></div>
        </div>
        <div className="tr-segment-body" style={{ fontSize }}><p className="tr-source">{segment.source_text || '正在聆听…'}</p><div className="tr-target">
          {target ? <p>{target}{segment.translation_state === 'streaming' && <span className="inline-block w-1 h-4 ml-1 bg-emerald-600 animate-pulse align-middle" />}</p> : <span className="tr-muted text-xs font-normal">{segment.asr_state === 'partial' ? '正在听译…' : segment.asr_state === 'interrupted' ? '原文未定稿' : segment.translation_state === 'error' ? '这一段翻译未完成' : <span className="inline-flex gap-2 items-center"><LoaderCircle size={12} className="animate-spin" />{segment.translation_state === 'streaming' ? '正在翻译…' : '等待翻译…'}</span>}</span>}
          {segment.translation_state === 'error' && <div className="tr-row mt-2"><span className="text-[11px] text-red-500">{segmentErrorLabel(segment.error_code)}</span>{onRetry && canRetrySegment(segment) && <button disabled={retrying === segment.segment_id} className="tr-text-button inline-flex items-center gap-1" onClick={async () => { setRetrying(segment.segment_id); try { await onRetry(segment); toast('已提交重试', 'success'); } catch (e) { toast(errorMessage(e), 'error'); } finally { setRetrying(null); } }}><RefreshCw size={11} />重试</button>}</div>}
        </div></div>
      </article>;
      })}
      {search && !shown.length && <div className="tr-empty"><p>没有匹配的句子</p></div>}
      {!search && !shown.length && <div className="tr-empty"><p>这份记录还没有字幕</p></div>}
      {unseen > 0 && <button className="tr-button tr-follow" onClick={() => { following.current = true; scroll.current?.scrollTo({ top: scroll.current.scrollHeight, behavior: 'smooth' }); setUnseen(0); }}><ArrowDown size={13} />回到最新 · {unseen} 句</button>}
    </div>
  </div>;
}
