import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, Eye, EyeOff, LoaderCircle, RefreshCw } from 'lucide-react';
import { checkEmail, getAuthStatus, login, loginPassword, register, resetPassword, sendCode, type AuthStatus } from '../api/auth';
import { ApiError } from '../api/client';
import { clearProfile, clearToken, refreshProfile, saveToken } from '../utils/token';
import AgreementScreen from './AgreementScreen';
import { BrandMark } from '../components/Brand';

type Mode = 'login' | 'register' | 'reset';
const errorText = (error: unknown) => error instanceof Error ? error.message : '请求失败，请稍后重试';
export default function AuthScreen({ onLogin, expectedEmail, onClose, initialMode = 'login' }: { onLogin: (isNew?: boolean) => void; expectedEmail?: string; onClose?: () => void; initialMode?: Mode }) {
  const [mode, setMode] = useState<Mode>(initialMode); const [passwordLogin, setPasswordLogin] = useState(true);
  const [status, setStatus] = useState<AuthStatus | null>(null); const [statusError, setStatusError] = useState(''); const [checking, setChecking] = useState(true);
  const [email, setEmail] = useState(expectedEmail || ''); const [code, setCode] = useState(''); const [password, setPassword] = useState(''); const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false); const [agreed, setAgreed] = useState(false); const [agreement, setAgreement] = useState<'service' | 'privacy' | null>(null);
  const [error, setError] = useState(''); const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({}); const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false); const [sending, setSending] = useState(false); const [cooldowns, setCooldowns] = useState<Record<string, number>>({}); const [now, setNow] = useState(Date.now);
  const inFlight = useRef(false); const sendingRef = useRef(false); const mounted = useRef(true);
  const isRegister = mode === 'register'; const isReset = mode === 'reset'; const requiresCode = mode !== 'login' || !passwordLogin;
  const emailReady = !!status?.email_enabled; const registrationEnabled = emailReady && status?.registration_enabled !== false;
  const codeLoginEnabled = emailReady && status?.code_login_enabled !== false; const passwordLoginEnabled = status?.password_login_enabled !== false;
  const codeAllowed = isRegister ? registrationEnabled : isReset ? emailReady : codeLoginEnabled;
  const methodEnabled = mode !== 'login' ? codeAllowed : passwordLogin ? passwordLoginEnabled : codeLoginEnabled;
  const unavailable = !!statusError || !status || !methodEnabled; const emailKey = email.trim().toLowerCase();
  const cooldownKey = `${mode}:${emailKey}`;
  const countdown = Math.max(0, Math.ceil(((cooldowns[cooldownKey] || 0) - now) / 1000));
  const emailValid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
  const loadStatus = useCallback(async () => {
    setChecking(true); setStatusError('');
    try { const result = await getAuthStatus(); if (!result || typeof result.email_enabled !== 'boolean') throw new Error('登录服务返回了无效状态，请重试');
      if (mounted.current) { setStatus(result); if (!result.email_enabled || result.code_login_enabled === false) setPasswordLogin(true); else if (result.password_login_enabled === false) setPasswordLogin(false); }
    } catch (e) { if (mounted.current) { setStatus(null); setStatusError(errorText(e)); } } finally { if (mounted.current) setChecking(false); }
  }, []);
  useEffect(() => { mounted.current = true; void loadStatus(); return () => { mounted.current = false; }; }, [loadStatus]);
  useEffect(() => { if (!countdown) return; const timer = setTimeout(() => setNow(Date.now()), 1000); return () => clearTimeout(timer); }, [countdown, cooldownKey]);
  const changeMode = (next: Mode) => { setMode(next); setCode(''); setPassword(''); setConfirmPassword(''); setError(''); setFieldErrors({}); setNotice(''); setShowPassword(false); };
  const deliverCode = async () => {
    if (sendingRef.current || inFlight.current || countdown || !codeAllowed) return;
    setError(''); setNotice(''); if (!emailValid) { setFieldErrors({ email: '请输入有效的邮箱地址' }); return; }
    sendingRef.current = true; setSending(true);
    try {
      if (!isReset) { const { exists, has_password: hasPassword } = await checkEmail(emailKey);
        if (isRegister && exists && hasPassword !== false) throw new Error('该邮箱已注册，请切换到登录');
        if (!isRegister && !exists) throw new Error('该邮箱未注册，请先创建账号'); }
      const result = await sendCode(emailKey, mode);
      if (!result.ok || typeof result.cooldown !== 'number' || !Number.isFinite(result.cooldown)) throw new Error('验证码发送响应不完整，请重试');
      if (!mounted.current) return;
      const sentAt = Date.now(); setNow(sentAt); setCooldowns(old => ({ ...old, [cooldownKey]: sentAt + Math.max(0, result.cooldown) * 1000 }));
      setNotice('验证码已发送，请检查收件箱和垃圾邮件。');
    } catch (e) { setError(errorText(e)); } finally { sendingRef.current = false; if (mounted.current) setSending(false); }
  };
  const submit = async (event: React.FormEvent) => {
    event.preventDefault(); if (inFlight.current || sendingRef.current || unavailable || checking) return;
    setError(''); setNotice(''); const errors: Record<string, string> = {};
    if (!emailValid) errors.email = '请输入有效的邮箱地址';
    if (!agreed) errors.agreed = '请先阅读并同意服务协议和隐私政策';
    if (requiresCode && !/^\d{6}$/.test(code)) errors.code = '请输入 6 位验证码';
    if ((mode !== 'login' || passwordLogin) && !password) errors.password = '请输入密码';
    if (mode !== 'login' && (password.length < 8 || password.length > 128)) errors.password = '密码需为 8～128 位';
    if (mode !== 'login' && password !== confirmPassword) errors.confirm = '两次密码不一致';
    setFieldErrors(errors); if (Object.keys(errors).length) return;
    inFlight.current = true; setBusy(true);
    try {
      if (isReset) { await resetPassword(emailKey, code, password); changeMode('login'); setPasswordLogin(true); setNotice('密码已更新，请使用新密码登录。其他设备需要重新登录。'); return; }
      const result = isRegister ? await register(emailKey, code, password) : passwordLogin ? await loginPassword(emailKey, password) : await login(emailKey, code);
      if (typeof result.token !== 'string' || !result.token.trim() || typeof result.email !== 'string' || result.email.toLowerCase() !== emailKey || (expectedEmail && result.email.toLowerCase() !== expectedEmail.toLowerCase())) throw new Error('登录响应与当前账号不一致，请重试');
      await saveToken(result.token);
      try { await refreshProfile(result.email); } catch (e) { if (e instanceof ApiError && e.status === 401) { await clearToken(); await clearProfile(); } throw e; }
      if (mounted.current) onLogin(isRegister || result.is_new);
    } catch (e) { setError(errorText(e)); } finally { inFlight.current = false; if (mounted.current) setBusy(false); }
  };
  const fieldError = (field: string) => fieldErrors[field] ? <p className="auth-field-error" role="alert">{fieldErrors[field]}</p> : null;
  return <div className={`auth-shell ${expectedEmail ? 'reauth-shell' : ''}`}>
    <aside className="auth-story"><div className="auth-wordmark"><BrandMark size={36} /><span>译言<small>语言之间，工作继续。</small></span></div><div className="auth-story-body"><span className="auth-kicker">你的桌面翻译助手</span><h1>让理解，<br />自然发生。</h1><p>会议里的下一句话，文档里的一个段落。<br />在需要的地方，找到清楚的表达。</p><div className="auth-sample"><div className="auth-sample-heading"><span className="tr-status-dot" />双语笔记 <span>英语 → 中文</span></div><p>Good ideas deserve to be understood.</p><strong>好的想法，值得被理解。</strong><footer>实时字幕 <span>·</span> 文字翻译 <span>·</span> 个人术语</footer></div></div><footer className="auth-story-footer">译言 / YIYAN <span>DESKTOP EDITION</span></footer></aside>
    <main className="auth-main"><div className="auth-form-wrap">{onClose && <button className="tr-text-button auth-back" onClick={onClose}><ArrowLeft size={14} />返回当前工作</button>}<div className="auth-mobile-brand"><BrandMark /><span>译言</span></div>
      <h2>{isRegister ? '创建账号' : isReset ? '找回密码' : expectedEmail ? '继续你的工作' : '欢迎回来'}</h2><p className="auth-subtitle">{isRegister ? '保存你的翻译、术语和常用表达。' : isReset ? '验证邮箱后，为账号设置一个新密码。' : expectedEmail ? '登录已过期，当前窗口的内容仍然保留。' : '登录后，回到你的翻译工作台。'}</p>
      {checking ? <p className="auth-feedback"><LoaderCircle size={15} className="animate-spin" />正在检查登录服务…</p> : (statusError || !emailReady || !methodEnabled) && <div className="auth-service-notice" role="status"><p>{statusError ? '暂时无法连接登录服务，请检查网络后重试。' : !emailReady ? '验证码邮件暂不可用。已有账号可以使用密码登录。' : isRegister ? '当前服务暂未开放注册。请选择可用的登录方式。' : '当前登录方式暂不可用，请选择其他方式。'}</p><button type="button" onClick={() => void loadStatus()} className="tr-text-button"><RefreshCw size={12} />重新检测</button></div>}
      {mode === 'login' && <div className="auth-methods"><button type="button" disabled={busy || sending || !passwordLoginEnabled} onClick={() => { setPasswordLogin(true); setError(''); }} className={passwordLogin ? 'active' : ''}>密码登录</button><button type="button" disabled={!codeLoginEnabled || busy || sending} onClick={() => { setPasswordLogin(false); setError(''); }} className={!passwordLogin ? 'active' : ''}>验证码登录</button></div>}
      <form onSubmit={event => void submit(event)} noValidate>
        <div className="auth-field"><label htmlFor="auth-email">邮箱地址</label><input id="auth-email" type="email" autoComplete="email" autoCapitalize="off" maxLength={255} placeholder="name@example.com" value={email} disabled={busy || sending || !!expectedEmail} aria-invalid={!!fieldErrors.email} onChange={e => { if (e.target.value.trim().toLowerCase() !== emailKey) { setCode(''); setNotice(''); } setEmail(e.target.value); setNow(Date.now()); setError(''); }} />{fieldError('email')}</div>
        {requiresCode && <div className="auth-field"><label htmlFor="auth-code">验证码</label><div className="auth-code-row"><input id="auth-code" inputMode="numeric" autoComplete="one-time-code" placeholder="6 位数字" value={code} maxLength={6} disabled={busy || !codeAllowed} aria-invalid={!!fieldErrors.code} onChange={e => setCode(e.target.value.replace(/\D/g, ''))} /><button type="button" disabled={!codeAllowed || !emailValid || !!countdown || sending || busy} onClick={() => void deliverCode()}>{sending ? '发送中…' : countdown ? `${countdown}s 后重发` : '发送验证码'}</button></div>{fieldError('code')}</div>}
        {(mode !== 'login' || passwordLogin) && <div className="auth-field"><label htmlFor="auth-password">{mode !== 'login' ? '设置密码' : '密码'}</label><div className="auth-password"><input id="auth-password" type={showPassword ? 'text' : 'password'} autoComplete={mode !== 'login' ? 'new-password' : 'current-password'} placeholder={mode !== 'login' ? '8～128 位字符' : '输入登录密码'} maxLength={128} value={password} disabled={busy} aria-invalid={!!fieldErrors.password} onChange={e => setPassword(e.target.value)} /><button type="button" aria-label={showPassword ? '隐藏密码' : '显示密码'} onClick={() => setShowPassword(v => !v)}>{showPassword ? <EyeOff size={17} /> : <Eye size={17} />}</button></div>{fieldError('password')}{mode !== 'login' && <small>至少 8 位，可以包含字母、数字和符号。</small>}</div>}
        {mode !== 'login' && <div className="auth-field"><label htmlFor="auth-confirm">确认密码</label><input id="auth-confirm" type={showPassword ? 'text' : 'password'} autoComplete="new-password" placeholder="再次输入密码" maxLength={128} value={confirmPassword} disabled={busy} aria-invalid={!!fieldErrors.confirm} onChange={e => setConfirmPassword(e.target.value)} />{fieldError('confirm')}</div>}
        {mode === 'login' && passwordLogin && <div className="auth-forgot"><button type="button" onClick={() => changeMode('reset')}>忘记密码？</button></div>}
        <div className="auth-agreement"><input id="auth-agreed" type="checkbox" disabled={busy} checked={agreed} onChange={e => setAgreed(e.target.checked)} /><div><label htmlFor="auth-agreed">已阅读并同意 </label><button type="button" onClick={() => setAgreement('service')}>服务协议</button> 和 <button type="button" onClick={() => setAgreement('privacy')}>隐私政策</button></div></div>{fieldError('agreed')}
        {error && <p role="alert" className="auth-error">{error}</p>}{notice && <p role="status" className="auth-success"><Check size={15} />{notice}</p>}
        <button type="submit" disabled={busy || sending || unavailable || checking} className="auth-submit">{busy && <LoaderCircle size={16} className="animate-spin" />}{busy ? '处理中…' : isRegister ? '注册并进入工作台' : isReset ? '更新密码' : '登录'}{!busy && <ArrowRight size={16} />}</button>
      </form>
      <div className="auth-switch">{mode === 'login' ? '还没有账号？' : '已有账号？'} <button type="button" disabled={busy || sending} onClick={() => changeMode(mode === 'login' ? 'register' : 'login')}>{mode === 'login' ? '创建账号' : '去登录'}</button></div>
    </div><footer className="auth-main-footer">文字、声音与理解之间。{window.electronAPI?.window?.quit && <button className="tr-text-button ml-4" onClick={() => void window.electronAPI!.window.quit!()}>退出应用</button>}</footer></main>{agreement && <AgreementScreen type={agreement} onClose={() => setAgreement(null)} />}
  </div>;
}
