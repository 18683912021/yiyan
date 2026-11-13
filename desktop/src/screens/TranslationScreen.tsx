import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRightLeft, AudioLines, BookOpen, Check, Download, Headphones, Languages, LoaderCircle, Mic, Monitor, Pause, Play, Settings2, Square, Volume2 } from 'lucide-react';
import { glossaryApi, translationApi } from '../api/translation';
import { useTranslationSession } from '../features/translation/TranslationSessionProvider';
import { useLocalPreferences } from '../features/translation/local-preferences';
import { activeStatuses, DEFAULT_TRACKS, type Glossary, type Track, type Source, type Language } from '../features/translation/types';
import { LANGUAGES } from '../features/translation/languages';
import { errorMessage, languageName, stateLabels, timeLabel, connectionLabels, sourceName } from '../features/translation/presentation';
import { captureFailureDescription, isCaptureFailure, microphoneOnly } from '../features/translation/capture-recovery';
import { ErrorNotice } from '../features/translation/components/Primitives';
import TranslationTimeline from '../features/translation/components/TranslationTimeline';
import DeviceCheck from '../features/translation/components/DeviceCheck';
import { useToast } from '../components/Toast';
export default function TranslationScreen() {
  const { snapshot, start, stop, pause, resume, cancelStart, busy, preflighting, commandError, desktopAvailable } = useTranslationSession();
  const [tracks, setTracks] = useState<Track[]>(DEFAULT_TRACKS);
  const [title, setTitle] = useState(''); const [glossaryId, setGlossaryId] = useState('');
  const [glossaries, setGlossaries] = useState<Glossary[]>([]); const [glossaryError, setGlossaryError] = useState('');
  const [recoveryNote, setRecoveryNote] = useState('');
  const [scenario, setScenario] = useState('meeting'); const [showConfig, setShowConfig] = useState(false); const [speechLanguages, setSpeechLanguages] = useState(['zh', 'en']);
  const [checkDevices, setCheckDevices] = useState(false); const [diagnostics, setDiagnostics] = useState(false);
  const { preferences, update } = useLocalPreferences();
  const { confirm, toast } = useToast();
  const active = activeStatuses.has(snapshot.status);
  const transitioning = busy || ['preparing', 'pausing', 'resuming', 'draining'].includes(snapshot.status);
  const preparingAudio = snapshot.status === 'preparing' || snapshot.status === 'resuming';
  const preparationDescription = `请检查系统授权弹窗，并允许访问所选音源。${snapshot.status === 'preparing' ? '首次授权可能需要一些时间；也可以点击“取消准备”稍后重试。' : '授权完成后将继续翻译，请等待音频设备就绪。'}`;
  const effectiveTracks = active ? snapshot.session?.tracks || tracks : tracks;
  const loadConfiguration = useCallback(async () => {
    setGlossaryError('');
    try { const [p, g] = await Promise.all([translationApi.preferences(), glossaryApi.list()]); if (p.tracks?.length) setTracks(p.tracks); setGlossaries(g.items); setGlossaryId(g.items.some(item => item.id === p.glossary_id) ? p.glossary_id || '' : ''); }
    catch (e) { setGlossaryError(errorMessage(e)); }
  }, []);
  useEffect(() => { void loadConfiguration(); void translationApi.capabilities().then(c => setSpeechLanguages(c.languages)).catch(() => {}); }, [loadConfiguration]);
  const setMode = (both: boolean) => { setRecoveryNote(''); setTracks(both ? [{ source: 'system', source_language: 'en', target_language: 'zh' }, { source: 'mic', source_language: 'zh', target_language: 'en' }] : [tracks[0] || DEFAULT_TRACKS[0]!]); };
  const setDirection = (index: number, language: Language) => setTracks(current => current.map((track, i) => i === index ? { ...track, source_language: language, target_language: track.target_language === language ? (language === 'zh' ? 'en' : 'zh') : track.target_language } : track));
  const run = async (discardUnsaved = false) => {
    if (!discardUnsaved && ['partial', 'interrupted', 'failed'].includes(snapshot.status) && snapshot.error && snapshot.segments.length) {
      confirm('上一段会话有字幕尚未确认保存', '开始新会话会清除当前窗口中的旧字幕。建议先取消并导出当前文本；确认后将放弃未保存内容。', () => { void run(true); }); return;
    }
    try { setRecoveryNote(''); if (discardUnsaved) await window.electronAPI?.translation.logout({ discardUnsaved: true }); await start(title, tracks, glossaryId); }
    catch (e) { toast(captureFailureDescription(errorMessage(e)), 'error'); }
  };
  const finish = () => confirm('结束并保存翻译', '停止采集后会等待最后一句识别和译文完成。请在收尾结束后再退出应用。', () => { void stop().catch(e => toast(captureFailureDescription(errorMessage(e)), 'error')); });
  const emergencyExport = async () => {
    try {
      const lines = [snapshot.session?.title || '当前翻译字幕', '导出范围：仅当前窗口可用的最近字幕，不是完整本地备份。完整已保存历史请到翻译记录查看。', '识别中、失败和未完成内容按当前状态保留。', '', ...snapshot.segments.flatMap(segment => [`[${timeLabel(segment.start_ms)}] ${sourceName(segment.source)}${segment.asr_state !== 'final' ? ' · 原文未定稿' : ''}`, segment.source_text, segment.translation_text || '（译文未完成）', ''])];
      const saved = await window.electronAPI?.fileConvert.saveFile(new TextEncoder().encode(lines.join('\n')), '当前窗口翻译字幕.txt');
      if (saved) toast('已导出当前窗口可用的字幕', 'success');
    } catch (e) { toast(captureFailureDescription(errorMessage(e)), 'error'); }
  };
  const issue = commandError || snapshot.error;
  const unexpectedGaps = snapshot.gaps.filter(gap => gap.reason !== 'paused');
  return <div className="tr-page">
    <header className="tr-page-heading"><div><div className="tr-eyebrow">LIVE TRANSLATION</div><h1>实时翻译</h1><p>选择音源，开始听译。记录会随字幕持续保存。</p></div><button className="tr-button" onClick={() => void window.electronAPI?.window.toggleOverlay().catch(e => toast(captureFailureDescription(errorMessage(e)), 'error'))} disabled={!desktopAvailable}><Monitor size={14} />字幕浮窗</button></header>
    <div className="tr-workspace">
      {!active && <div className="scenario-row"><span className="tr-muted text-xs mr-2">常用场景</span>{[{ id: 'meeting', label: '会议听译' }, { id: 'course', label: '课程 / 视频' }, { id: 'conversation', label: '远程交流' }, { id: 'dictation', label: '口述翻译' }].map(item => <button key={item.id} disabled={busy} className={scenario === item.id ? 'active' : ''} onClick={() => { setScenario(item.id); setTracks(item.id === 'conversation' ? [{ source: 'system', source_language: 'en', target_language: 'zh' }, { source: 'mic', source_language: 'zh', target_language: 'en' }] : [{ source: item.id === 'dictation' ? 'mic' : 'system', source_language: item.id === 'dictation' ? 'zh' : 'en', target_language: item.id === 'dictation' ? 'en' : 'zh' }]); }}>{item.label}</button>)}</div>}
      {active && <div className="live-config-summary"><AudioLines size={15} />{effectiveTracks.map(t => <span key={t.source}>{sourceName(t.source)} · {languageName(t.source_language)} → {languageName(t.target_language)}</span>)}<span className="flex-1" /><button className="tr-text-button" onClick={() => setShowConfig(!showConfig)}>{showConfig ? '收起设置' : '查看设置'}</button></div>}
      {(!active || showConfig) && <section className="tr-card tr-config">
        <div className="tr-between"><div className="tr-segmented"><button disabled={active || busy} className={effectiveTracks.length === 1 ? 'active' : ''} onClick={() => setMode(false)}><span className="inline-flex items-center gap-1.5"><Headphones size={13} />单向听译</span></button><button disabled={active || busy} className={effectiveTracks.length === 2 ? 'active' : ''} onClick={() => setMode(true)}><span className="inline-flex items-center gap-1.5"><ArrowRightLeft size={13} />双向交流</span></button></div><button className="tr-text-button inline-flex items-center gap-1.5" disabled={active || busy} onClick={() => setCheckDevices(true)}><Settings2 size={13} />设备检测</button></div>
        <div className="tr-config-grid">
          <div className="tr-field"><label>会话名称</label><input className="tr-input" maxLength={100} placeholder="例如：英文产品分享" value={active ? snapshot.session?.title || title : title} disabled={active || busy} onChange={e => setTitle(e.target.value)} /></div>
          <div className="tr-field"><label>{effectiveTracks.length === 2 ? '每路音源的翻译方向' : '音源与语言方向'}</label>{effectiveTracks.map((track, i) => <div className="tr-row" key={track.source}>
            {effectiveTracks.length === 1 ? <select aria-label="音频来源" className="tr-select flex-1" disabled={active || busy} value={track.source} onChange={e => { setRecoveryNote(''); setTracks([{ ...track, source: e.target.value as Source }]); }}><option value="system">系统音频</option><option value="mic">麦克风</option></select> : <span className="tr-muted text-[11px] w-[60px]">{track.source === 'mic' ? '麦克风' : '系统音频'}</span>}
            <select aria-label={`${track.source}翻译方向`} className="tr-select flex-1" disabled={active || busy} value={track.source_language} onChange={e => setDirection(i, e.target.value as Language)}>{LANGUAGES.filter(l => speechLanguages.includes(l.code)).map(l => <option key={l.code} value={l.code}>{l.label}{!['zh', 'en'].includes(l.code) ? ' · 试用' : ''}</option>)}</select><span className="tr-muted">→</span><select aria-label={`${track.source}目标语言`} className="tr-select flex-1" disabled={active || busy} value={track.target_language} onChange={e => setTracks(current => current.map((t, index) => index === i ? { ...t, target_language: e.target.value as Language } : t))}>{LANGUAGES.filter(l => l.code !== track.source_language).map(l => <option key={l.code} value={l.code}>{l.label}</option>)}</select>
          </div>)}</div>
          <div className="tr-field"><label className="inline-flex items-center gap-1"><BookOpen size={11} />术语表</label><select className="tr-select" disabled={active || busy || !!glossaryError} value={glossaryId} onChange={e => setGlossaryId(e.target.value)}><option value="">通用翻译 · 不使用术语表</option>{glossaries.map(g => <option value={g.id} key={g.id}>{g.name} · {g.entries.length} 词</option>)}</select>{glossaryError && <span className="text-[10px] text-red-500">默认设置或词表加载失败 <button className="tr-text-button" onClick={() => void loadConfiguration()}>重试加载</button></span>}</div>
        </div>
        {active && <p className="tr-muted text-[10px] mt-3">音源、语言和术语已固定；需要修改时请结束后新建会话。</p>}
      </section>}
      {issue && <div className="mb-3"><ErrorNotice message={isCaptureFailure(issue) ? captureFailureDescription(issue) : issue} />{isCaptureFailure(issue) && <section className="tr-card p-3 mt-2" aria-label="音频采集失败后的恢复操作"><p className="text-xs leading-6 tr-muted">{active ? '请先结束当前会话，再重新检测设备或修改音源。' : '尚未取得可用音频。可以重新检测并选择设备，或主动改用麦克风；修改音源不会开始录音。'}</p><div className="tr-row mt-2 flex-wrap"><button className="tr-button" disabled={active || busy} onClick={() => setCheckDevices(true)}><Settings2 size={13} />重新检测设备</button>{tracks.some(track => track.source === 'system') && <button className="tr-button" disabled={active || busy} onClick={() => { setTracks(microphoneOnly(tracks)); setRecoveryNote('已改为单路麦克风。确认语言方向后，点击开始翻译；当前没有启动录音。'); }}><Mic size={13} />改用麦克风</button>}</div>{recoveryNote && <p role="status" className="text-xs mt-2 leading-6" style={{ color: 'var(--tr-accent)' }}>{recoveryNote}</p>}</section>}</div>}
      {unexpectedGaps.length > 0 && <div className="tr-notice mb-3"><span>本次存在 {unexpectedGaps.length} 处音频缺口。已保存的字幕仍可查看，缺口期间的语音无法恢复。</span></div>}
      <div className="tr-between mb-3"><div className="tr-row"><span className="text-xs font-semibold">{active ? snapshot.session?.title || '当前会话' : snapshot.segments.length ? '最近一次翻译' : '双语工作台'}</span><span className="tr-badge neutral">{snapshot.segments.filter(s => s.asr_state === 'final').length} 句</span></div><div className="tr-row">{snapshot.segments.length > 0 && <button className="tr-text-button inline-flex items-center gap-1" title="导出当前窗口可用的最近字幕。完整已保存历史请到翻译记录查看。" onClick={() => void emergencyExport()}><Download size={12} />导出当前文本</button>}<button className="tr-text-button" onClick={() => setDiagnostics(v => !v)}>连接状态</button><div className="tr-segmented"><button className={!preferences.translationOnly ? 'active' : ''} onClick={() => void update({ translationOnly: false })}>原译对照</button><button className={preferences.translationOnly ? 'active' : ''} onClick={() => void update({ translationOnly: true })}>仅译文</button></div></div></div>
      {diagnostics && <div className="tr-card p-3 mb-3 text-[11px] tr-muted flex gap-5 flex-wrap"><span>连接：{connectionLabels[snapshot.connection] || snapshot.connection}</span><span>待翻译：{snapshot.pending_count}</span><span>传输丢帧：{snapshot.dropped_frames}</span><span>最后事件：{snapshot.last_event_seq}</span><span>保存：{['completed', 'partial'].includes(snapshot.status) && !snapshot.error ? '服务端已确认' : snapshot.error && ['partial', 'interrupted', 'failed'].includes(snapshot.status) ? '部分字幕尚未确认，请导出当前文本' : active ? '按字幕段持续保存' : '暂无待保存会话'}</span></div>}
      <section className="tr-card tr-timeline-card">
        {snapshot.segments.length ? <TranslationTimeline segments={snapshot.segments} translationOnly={preferences.translationOnly} fontSize={preferences.fontSize} onRetry={active ? async segment => { await translationApi.retry(segment.session_id, segment.segment_id); } : undefined} /> : <div className="tr-welcome"><div className="tr-welcome-mark">{active ? <AudioLines size={32} className="animate-pulse" /> : <Languages size={32} strokeWidth={1.4} />}</div><h2>{preparingAudio ? '正在准备音频设备' : active ? snapshot.status === 'paused' ? '翻译已暂停' : '正在等待语音' : '准备开始翻译'}</h2><p>{preparingAudio ? preparationDescription : active ? '原文将在这里实时更新，语句确认后自动翻译。请检查音源电平，并开始说话或播放内容。' : '播放电脑声音或对着麦克风说话，原文与译文会按句出现在这里。'}</p>{!active && <div className="tr-welcome-steps"><span><b>1</b>选择音源</span><span><b>2</b>确认语言</span><span><b>3</b>开始翻译</span></div>}</div>}
      </section>
      <footer className="tr-session-footer"><div className="tr-row flex-wrap"><span className={`tr-badge ${snapshot.status === 'live' ? '' : 'neutral'}`}><span className="tr-status-dot" />{preflighting ? '正在检查翻译服务' : stateLabels[snapshot.status] || snapshot.status}</span><span className="tabular-nums">{timeLabel(snapshot.elapsed_ms)}</span>{effectiveTracks.map(track => <div key={track.source} className="tr-meter">{track.source === 'mic' ? <Mic size={12} /> : <Volume2 size={12} />}<div className="tr-meter-track"><span style={{ width: `${Math.min(100, snapshot.levels[track.source] * 100)}%` }} /></div></div>)}{snapshot.pending_count > 0 && <span>待翻译 {snapshot.pending_count} 句</span>}</div><div className="tr-row">
        {!active && snapshot.session && snapshot.session_id && <Link className="tr-button" to={`/history/${snapshot.session_id}`}><Check size={13} />查看记录</Link>}
        {preflighting || snapshot.status === 'preparing' ? <button className="tr-button" onClick={() => void cancelStart().catch(e => toast(captureFailureDescription(errorMessage(e)), 'error'))}>取消准备</button> : active ? <><button className="tr-button" disabled={transitioning || !['live', 'paused'].includes(snapshot.status)} onClick={() => void (snapshot.status === 'paused' ? resume() : pause()).catch(e => toast(captureFailureDescription(errorMessage(e)), 'error'))}>{snapshot.status === 'paused' ? <Play size={13} /> : <Pause size={13} />}{snapshot.status === 'paused' ? '继续' : '暂停'}</button><button className="tr-button danger" disabled={transitioning} onClick={finish}>{transitioning ? <LoaderCircle size={13} className="animate-spin" /> : <Square size={11} />} {snapshot.status === 'draining' ? '正在保存…' : '结束'}</button></> : <button className="tr-button primary large" disabled={busy || !desktopAvailable} onClick={() => void run()}><Play size={13} fill="currentColor" />{busy ? '正在准备…' : snapshot.session_id ? '开始新会话' : '开始翻译'}</button>}
      </div></footer>
      {!desktopAvailable && <div className="tr-notice mb-4"><span>音频采集仅在桌面应用可用。当前浏览器可以管理术语和翻译记录。</span></div>}
    </div>
    {checkDevices && <DeviceCheck onClose={() => setCheckDevices(false)} />}
  </div>;
}
