import { copyText } from '../utils/clipboard';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { GripHorizontal, Languages, Lock, X, ChevronLeft, ChevronRight, Copy, Radio } from 'lucide-react';
import type { SubtitlePreferences, TranslationSnapshot } from '../../electron/translation/contracts';
import { errorMessage, sourceName, stateLabels } from '../features/translation/presentation';
import { liveSubtitleSegments, subtitleTranslation } from '../../electron/translation/subtitle-projection';
export default function SubtitleOverlayScreen() {
  const [error, setError] = useState(''); const [notice, setNotice] = useState('');
  useEffect(() => { if (!notice) return; const timer = setTimeout(() => setNotice(''), 1800); return () => clearTimeout(timer); }, [notice]);
  const [snapshot, setSnapshot] = useState<TranslationSnapshot | null>(null);
  const [preferences, setPreferences] = useState<SubtitlePreferences>({ fontSize: 24, opacity: .85, translationOnly: false, locked: false });
  const [reviewId, setReviewId] = useState<string | null>(null); const [expired, setExpired] = useState(false);
  const [constrained, setConstrained] = useState(false);
  const textRef = useRef<HTMLDivElement>(null); const contentRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const text = textRef.current; const content = contentRef.current;
    const fit = window.electronAPI?.window.fitSubtitleContent;
    if (!text || !content || !fit) return;
    let disposed = false; let frame = 0; let generation = 0;
    const measure = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const request = ++generation;
        // Use the natural content height, not the current scroll viewport height.
        const style = getComputedStyle(text);
        const height = Math.ceil(content.getBoundingClientRect().height + window.innerHeight - text.clientHeight + parseFloat(style.paddingTop) + parseFloat(style.paddingBottom) + 4);
        void fit(height).then(result => { if (!disposed && request === generation) setConstrained(result.constrained); }).catch(e => { if (!disposed) setError(errorMessage(e)); });
      });
    };
    const observer = new ResizeObserver(measure); observer.observe(content); observer.observe(text);
    window.addEventListener('resize', measure); measure();
    return () => { disposed = true; cancelAnimationFrame(frame); observer.disconnect(); window.removeEventListener('resize', measure); };
  }, []);
  useEffect(() => {
    document.documentElement.style.background = 'transparent'; document.body.style.background = 'transparent';
    const bridge = window.electronAPI; if (!bridge) return;
    let disposed = false;
    const accept = (next: TranslationSnapshot) => { setError(''); setSnapshot(old => !old || next.version >= old.version ? next : old); };
    const unsub = bridge.translation.onSnapshot(accept);
    const unpref = bridge.window.onSubtitlePreferences(setPreferences);
    bridge.translation.getSnapshot().then(s => { if (!disposed) accept(s); }).catch(e => { if (!disposed) setError(errorMessage(e)); });
    bridge.window.getSubtitlePreferences().then(p => { if (!disposed) setPreferences(p); }).catch(e => { if (!disposed) setError(errorMessage(e)); });
    return () => { disposed = true; unsub(); unpref(); };
  }, []);
  const recent = (snapshot?.segments || []).filter(s => s.asr_state === 'final').slice(-30);
  const selected = liveSubtitleSegments(snapshot?.segments || [], (snapshot?.session?.tracks.length ?? 0) > 1, preferences.translationOnly);
  const live = preferences.layout === 'strip' ? selected.slice(-1) : preferences.layout === 'conversation' ? [...selected].sort((a, b) => (a.source === 'system' ? 0 : 1) - (b.source === 'system' ? 0 : 1)) : selected;
  const reviewIndex = recent.findIndex(s => s.segment_id === reviewId);
  const signature = live.map(s => `${s.segment_id}:${s.source_text}:${subtitleTranslation(s)}:${s.translation_state}`).join('|');
  useEffect(() => { setExpired(false); if (!preferences.holdSeconds) return; const timer = setTimeout(() => setExpired(true), preferences.holdSeconds * 1000); return () => clearTimeout(timer); }, [signature, preferences.holdSeconds]);
  const visible = reviewIndex >= 0 ? [recent[reviewIndex]!] : expired && snapshot?.status === 'live' ? [] : live;
  const lineStyle = reviewIndex >= 0 ? undefined : { maxHeight: ((preferences.maxLines || 4) * 1.5) + 'em' };
  const showingPreview = visible.some(s => subtitleTranslation(s) !== s.translation_text);
  const previous = () => setReviewId(recent[Math.max(0, reviewIndex >= 0 ? reviewIndex - 1 : recent.length - 1)]?.segment_id || null);
  const next = () => setReviewId(reviewIndex >= recent.length - 1 ? null : recent[reviewIndex + 1]?.segment_id || null);
  return <div className={`tr-overlay layout-${preferences.layout || 'bilingual'}`}><section className="tr-overlay-card" style={{ background: `rgba(20,29,24,${preferences.opacity})` }}><header className="tr-overlay-bar"><Languages size={12} /><span>实时翻译 · {stateLabels[snapshot?.status || 'idle'] || snapshot?.status}</span><GripHorizontal size={17} className="mx-auto opacity-50" /><select aria-label="字幕布局" value={preferences.layout || 'bilingual'} onChange={e => void window.electronAPI?.window.updateSubtitlePreferences({ layout: e.target.value as SubtitlePreferences['layout'] }).catch(e => setError(errorMessage(e)))}><option value="strip">字幕条</option><option value="bilingual">双语对照</option><option value="conversation">交流双栏</option></select><button title="锁定字幕窗（Ctrl/⌘+Shift+U 解锁）" className="tr-icon-button text-white" onClick={() => void window.electronAPI?.window.updateSubtitlePreferences({ locked: true }).catch(e => setError(errorMessage(e)))}><Lock size={12} /></button><button title="关闭字幕窗" className="tr-icon-button text-white" onClick={() => void window.electronAPI?.window.closeOverlay().catch(e => setError(errorMessage(e)))}><X size={14} /></button></header>
    <div ref={textRef} className="tr-overlay-text" style={{ fontSize: preferences.fontSize }}><div ref={contentRef} className="tr-overlay-lines">{error && <p className="text-xs text-amber-200" role="alert">{error} · 请在主窗口检查连接</p>}{visible.length ? visible.map(segment => <div key={segment.segment_id} className="tr-overlay-segment"><small className="tr-overlay-track">{sourceName(segment.source)}</small>{!preferences.translationOnly && <p className="tr-overlay-source" style={lineStyle}><span>{segment.source_text}</span></p>}{!preferences.sourceOnly && <p className="tr-overlay-target" style={lineStyle}><span>{subtitleTranslation(segment) || (segment.translation_state === 'error' ? '翻译未完成 · 请在主窗口重试' : segment.asr_state === 'partial' ? '正在识别…' : '正在翻译…')}</span></p>}</div>) : <p className="text-white/50 text-base">{snapshot?.error || (expired ? '等待下一句…' : '开始翻译后，双语字幕将显示在这里')}</p>}</div></div>
    <footer className="subtitle-controls"><button title="回看上一句" disabled={!recent.length || reviewIndex === 0} onClick={previous}><ChevronLeft size={15} /></button><span>{notice || (reviewId ? `回看 · ${reviewIndex + 1} / ${recent.length}` : showingPreview && !preferences.sourceOnly ? '同传预览' : snapshot?.pending_count ? '正在翻译…' : '实时字幕')}</span><button title="下一句" disabled={!reviewId} onClick={next}><ChevronRight size={15} /></button>{reviewId && <button onClick={() => setReviewId(null)}><Radio size={13} />回到实时</button>}<button title="复制当前字幕" disabled={!visible.length} onClick={() => void copyText(visible.map(s => preferences.sourceOnly ? s.source_text : preferences.translationOnly ? subtitleTranslation(s) : `${s.source_text}\n${subtitleTranslation(s)}`).join('\n\n')).then(() => setNotice('已复制当前字幕')).catch(() => setError('复制失败，请回到工作台复制'))}><Copy size={13} /></button></footer>
    {constrained && <p className="tr-overlay-overflow">{preferences.locked ? '长字幕已达窗口上限 · Ctrl/⌘+Shift+U 解锁后可滚动查看' : '长字幕已达窗口上限 · 可滚动查看，完整记录请回到工作台'}</p>}
  </section></div>;
}
