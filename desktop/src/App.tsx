import { useCallback, useEffect, useState } from 'react';
import { HashRouter, NavLink, Navigate, Route, Routes } from 'react-router-dom';
import { AudioLines, Power, BookOpen, History, Languages, Moon, Settings2, Sun, TextCursorInput, Wrench } from 'lucide-react';
import { AUTHENTICATION_REQUIRED_EVENT } from './api/client';
import { AuthContext } from './utils/AuthContext';
import { clearProfile, clearToken, verifyToken, getProfile, getToken } from './utils/token';
import { useDarkMode } from './theme/tokens';
import { ToastProvider, useToast } from './components/Toast';
import { TranslationSessionProvider, useTranslationSession } from './features/translation/TranslationSessionProvider';
import { stateLabels } from './features/translation/presentation';
import QuickTranslationScreen from './screens/QuickTranslationScreen';
import AuthScreen from './screens/AuthScreen';
import TranslationScreen from './screens/TranslationScreen';
import TranslationHistoryScreen from './screens/TranslationHistoryScreen';
import TranslationDetailScreen from './screens/TranslationDetailScreen';
import GlossaryScreen from './screens/GlossaryScreen';
import SettingsScreen from './screens/SettingsScreen';
import { BrandMark } from './components/Brand';
import TextTranslationScreen from './screens/TextTranslationScreen';
import TextHistoryScreen from './screens/TextHistoryScreen';
import SavedPhrasesScreen from './screens/SavedPhrasesScreen';
import { Onboarding } from './components/Onboarding';
import TranslationToolsScreen from './screens/TranslationToolsScreen';
import SubtitleOverlayScreen from './screens/SubtitleOverlayScreen';
import { ErrorNotice, Loading } from './features/translation/components/Primitives';
import { isUnsavedTranscriptError, resolveStartupAccount } from './utils/authSession';
import { CANCEL_TRANSLATION_PREPARATION_EVENT } from './features/translation/preflight';
export default function App() {
  // Overlay has a restricted preload and never reads credentials or mounts capture.
  if (window.location.hash.startsWith('#/quick')) return <QuickTranslationScreen />;
  if (window.location.hash.startsWith('#/overlay')) return <SubtitleOverlayScreen />;
  return <ToastProvider><MainApp /></ToastProvider>;
}
function MainApp() {
  const [loggedIn, setLoggedIn] = useState(false); const [checking, setChecking] = useState(true); const [startupError, setStartupError] = useState('');
  const { dark, toggle } = useDarkMode(); const { toast, confirm } = useToast();
  const [authExpired, setAuthExpired] = useState(false);
  const [reauthEmail, setReauthEmail] = useState<string | null>(null); const [onboarding, setOnboarding] = useState(false);
  useEffect(() => { const onExpired = () => setAuthExpired(true); window.addEventListener(AUTHENTICATION_REQUIRED_EVENT, onExpired); return () => window.removeEventListener(AUTHENTICATION_REQUIRED_EVENT, onExpired); }, []);
  const reconnect = useCallback(async () => {
    setChecking(true); setStartupError('');
    try {
      const account = await resolveStartupAccount(verifyToken, async () => { await window.electronAPI?.translation.logout(); }, async () => { await clearToken(); await clearProfile(); });
      setLoggedIn(account !== 'signed-out'); setAuthExpired(account === 'preserve-transcript');
    } catch (e) { setStartupError(e instanceof Error ? e.message : '暂时无法验证登录，请检查服务连接'); }
    finally { setChecking(false); }
  }, []);
  useEffect(() => { void reconnect(); }, [reconnect]);
  const logout = useCallback(async () => {
    const finish = async (discardUnsaved = false) => {
      // Cancel pending REST preparation synchronously before stopping the desktop
      // manager, so a late preflight cannot start capturing while identity changes.
      window.dispatchEvent(new Event(CANCEL_TRANSLATION_PREPARATION_EVENT));
      try { await window.electronAPI?.translation.logout({ discardUnsaved }); await clearToken(); await clearProfile(); setLoggedIn(false); setAuthExpired(false); }
      catch (e) {
        const message = e instanceof Error ? e.message : '退出失败，请重试';
        if (!discardUnsaved && isUnsavedTranscriptError(e)) confirm('有字幕尚未确认保存', '继续退出将丢弃当前窗口未保存的字幕。建议取消后，在工作台导出当前文本，再退出账号。', () => { void finish(true); });
        else toast(message, 'error');
      }
    };
    await finish();
  }, [toast, confirm]);
  if (checking) return <div className="tr-app"><Loading label="正在打开你的工作台…" /></div>;
  if (startupError) return <div className="tr-app"><div className="tr-startup-error"><div className="tr-brand-mark"><Languages size={23} /></div><h1>暂时无法连接翻译服务</h1><p>你的登录信息仍保留。恢复服务连接后重试。</p><ErrorNotice message={startupError} retry={() => void reconnect()} /></div></div>;
  return <AuthContext.Provider value={{ logout }}>{loggedIn ? <HashRouter><TranslationSessionProvider><AppLayout dark={dark} toggleDark={toggle} authExpired={authExpired} onReauthenticate={() => { void getProfile().then(profile => { if (profile?.email) setReauthEmail(profile.email); else toast('当前账号信息不可用，请先导出字幕后退出登录', 'error'); }); }} />{onboarding && <Onboarding onDone={() => setOnboarding(false)} />}{reauthEmail && <div className="onboarding"><div className="reauth-dialog"><AuthScreen expectedEmail={reauthEmail} onClose={() => setReauthEmail(null)} onLogin={() => { void getToken().then(async token => { if (token) await window.electronAPI?.translation.refreshAuth?.(token); setReauthEmail(null); setAuthExpired(false); }).catch(e => toast(e instanceof Error ? e.message : '登录恢复失败', 'error')); }} /></div></div>}</TranslationSessionProvider></HashRouter> : <AuthScreen onLogin={isNew => { window.location.hash = '#/translate'; setAuthExpired(false); setLoggedIn(true); setOnboarding(!!isNew); }} />}</AuthContext.Provider>;
}
function AppLayout({ dark, toggleDark, authExpired, onReauthenticate }: { dark: boolean; toggleDark: () => void; authExpired: boolean; onReauthenticate: () => void }) {
  const { snapshot } = useTranslationSession();
  return <div className="tr-app"><aside className="tr-sidebar"><div className="tr-brand"><BrandMark size={34} /><span>译言<small>YIYAN DESKTOP</small></span></div><nav className="tr-nav"><NavLink to="/translate" title="实时翻译"><AudioLines size={17} /><span>实时翻译</span></NavLink><NavLink to="/text" title="文字翻译"><TextCursorInput size={17} /><span>文字翻译</span></NavLink><NavLink to="/history" title="翻译记录"><History size={17} /><span>翻译记录</span></NavLink><NavLink to="/glossaries" title="术语表"><BookOpen size={17} /><span>术语与收藏</span></NavLink><NavLink to="/tools" title="工具"><Wrench size={17} /><span>工具</span></NavLink></nav><div className="tr-sidebar-foot"><div className="tr-sidebar-note"><span className="tr-status-dot mr-1.5" style={{ color: snapshot.status === 'live' ? '#329584' : '#a8b3b9' }} />{stateLabels[snapshot.status] || snapshot.status}<br />你的桌面翻译助手</div><nav className="tr-nav"><NavLink to="/settings" title="设置"><Settings2 size={17} /><span>设置</span></NavLink></nav><div className="px-3 pt-4 tr-between"><button className="tr-icon-button" aria-label="切换主题" title="切换主题" onClick={toggleDark}>{dark ? <Sun size={16} /> : <Moon size={16} />}</button>{window.electronAPI?.window?.quit && <button className="tr-icon-button" title="退出应用（结束进程）" aria-label="退出应用" onClick={() => void window.electronAPI!.window.quit!()}><Power size={16} /></button>}</div></div></aside><main className="tr-content">{authExpired && <div className="tr-auth-warning" role="alert"><span>登录已过期，联网操作需要重新登录。当前窗口的字幕仍保留，可在工作台导出。</span><button className="tr-button" onClick={onReauthenticate}>重新登录</button></div>}<Routes><Route path="/" element={<Navigate to="/translate" replace />} /><Route path="/translate" element={<TranslationScreen />} /><Route path="/history" element={<TranslationHistoryScreen />} /><Route path="/text" element={<TextTranslationScreen />} /><Route path="/history/text" element={<TextHistoryScreen />} /><Route path="/saved" element={<SavedPhrasesScreen />} /><Route path="/tools" element={<TranslationToolsScreen />} /><Route path="/history/:sessionId" element={<TranslationDetailScreen />} /><Route path="/glossaries" element={<GlossaryScreen />} /><Route path="/settings" element={<SettingsScreen dark={dark} onToggleDark={toggleDark} />} /><Route path="*" element={<Navigate to="/translate" replace />} /></Routes></main></div>;
}
