import React, {useEffect, useState} from 'react';
import {Platform, Pressable, Text, View} from 'react-native';
import {
  getAuthStatus,
  login,
  loginPassword,
  register,
  resetPassword,
  sendCode,
} from '../api/auth';
import {API_BASE, saveServer} from '../config';
import {native} from '../native/mobile';
import {useLayout} from './layout';
import {
  Brand,
  Button,
  ErrorNotice,
  Field,
  Page,
  Sheet,
  c,
  s,
  useToast,
} from './kit';
export function ServerSheet({
  visible,
  close,
  saved,
}: {
  visible: boolean;
  close: () => void;
  saved?: () => void;
}) {
  const [server, setServer] = useState(API_BASE + '/api');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <Sheet
      title="连接翻译服务"
      visible={visible}
      close={close}
      dismissDisabled={busy}>
      <Text style={s.body}>
        填写你部署的译言服务地址。账号、翻译记录和术语本会在同一服务下同步。
      </Text>
      <Field
        label="服务地址"
        value={server}
        onChangeText={setServer}
        autoCapitalize="none"
        keyboardType="url"
        autoCorrect={false}
        placeholder="https://yiyan.iyouzi.cc/api"
      />
      <Text style={s.muted}>
        {Platform.OS === 'ios'
          ? 'iOS 模拟器可连接本机 127.0.0.1:8010；iPhone 请填写电脑的局域网地址或 HTTPS 服务地址。'
          : 'Android 本机调试可用 USB 转发，模拟器也可填写 http://10.0.2.2:8010。公网地址必须使用 HTTPS。'}
      </Text>
      <ErrorNotice message={error} />
      <Button
        title="保存地址"
        busy={busy}
        onPress={() => {
          setBusy(true);
          setError('');
          void saveServer(server)
            .then(() => {
              saved?.();
              close();
            })
            .catch(e => setError(e.message))
            .finally(() => setBusy(false));
        }}
      />
    </Sheet>
  );
}
export function Auth({authenticated}: {authenticated: () => void}) {
  const layout = useLayout();
  const [mode, setMode] = useState<'password' | 'code' | 'register' | 'reset'>(
    'password',
  );
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [agreed, setAgreed] = useState(false);
  const [legal, setLegal] = useState(false);
  const [server, setServer] = useState(false);
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [deadline, setDeadline] = useState(0);
  const [now, setNow] = useState(Date.now());
  const [emailEnabled, setEmailEnabled] = useState(true);
  const toast = useToast();
  const cooldown = Math.max(0, Math.ceil((deadline - now) / 1000));
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const load = () => {
    void getAuthStatus()
      .then(status => {
        setEmailEnabled(status.email_enabled);
        if (!status.email_enabled)
          setError(
            status.message || '邮箱服务暂不可用，已有账号可使用密码登录',
          );
      })
      .catch(e => setError(e.message));
  };
  useEffect(load, []);
  function switchMode(next: typeof mode) {
    setMode(next);
    setFieldErrors({});
    setVisible(false);
    setError('');
    setCode('');
    setPassword('');
    setConfirmation('');
  }
  function invalid(field: string, message: string): never {
    setFieldErrors({[field]: message});
    throw new Error(message);
  }
  function validate() {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()))
      invalid('email', '请填写有效的邮箱地址');
    if (!agreed) throw new Error('请先阅读并同意服务说明与隐私说明');
  }
  async function submit() {
    if (busy) return;
    setFieldErrors({});
    setError('');
    setBusy(true);
    try {
      validate();
      if (mode !== 'password' && !/^\d{6}$/.test(code))
        invalid('code', '请输入 6 位邮箱验证码');
      if (mode !== 'code' && !password) invalid('password', '请输入密码');
      if (mode === 'register' || mode === 'reset') {
        if (
          password.length < 8 ||
          password.length > 72 ||
          !/[A-Za-z]/.test(password) ||
          !/\d/.test(password)
        )
          invalid('password', '密码需为 8–72 位，包含字母和数字');
        if (password !== confirmation)
          invalid('confirmation', '两次输入的密码不一致');
      }
      const address = email.trim().toLowerCase();
      if (mode === 'reset') {
        await resetPassword(address, code, password);
        toast('密码已更新，请重新登录');
        switchMode('password');
        return;
      }
      const result =
        mode === 'password'
          ? await loginPassword(address, password)
          : mode === 'code'
          ? await login(address, code)
          : await register(address, code, password);
      await native.set('auth_token', result.token);
      await native.set('account_email', result.email);
      authenticated();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Page>
      <View style={{paddingTop: 4, gap: layout.compact ? 12 : 24}}>
        <Brand />
        {!layout.keyboard && !layout.landscape && !layout.compact && (
          <View style={{gap: 12}}>
            <Text
              style={{
                fontSize: layout.compact ? 24 : 32,
                lineHeight: layout.compact ? 32 : 43,
                color: c.ink,
                fontWeight: '600',
              }}>
              {layout.compact
                ? '听懂此刻，表达自如。'
                : '听懂此刻，\n表达自如。'}
            </Text>
            <Text style={s.muted}>
              身边的对话，随手的一段文字。{'\n'}让翻译回到简单、清楚的体验。
            </Text>
          </View>
        )}
      </View>
      <View style={[s.card, {gap: layout.compact ? 12 : 18}]}>
        <View style={s.spread}>
          <Text style={s.heading}>
            {
              {
                password: '欢迎回来',
                code: '验证码登录',
                register: '创建账号',
                reset: '找回密码',
              }[mode]
            }
          </Text>
          <Pressable
            disabled={busy}
            onPress={() =>
              switchMode(mode === 'register' ? 'password' : 'register')
            }
            style={{minHeight: 44, justifyContent: 'center'}}>
            <Text style={{color: c.green}}>
              {mode === 'register' ? '去登录' : '注册账号'}
            </Text>
          </Pressable>
        </View>
        <Field
          label="邮箱"
          value={email}
          error={fieldErrors.email}
          onChangeText={value => {
            setEmail(value);
            setFieldErrors(old => ({...old, email: ''}));
          }}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="email-address"
          autoComplete="email"
          editable={!busy}
          placeholder="you@example.com"
        />
        {mode !== 'password' && (
          <>
            <Field
              label="邮箱验证码"
              value={code}
              error={fieldErrors.code}
              onChangeText={value => {
                setCode(value);
                setFieldErrors(old => ({...old, code: ''}));
              }}
              keyboardType="number-pad"
              maxLength={6}
              autoComplete={Platform.OS === 'ios' ? 'one-time-code' : 'sms-otp'}
              textContentType="oneTimeCode"
              editable={!busy}
            />
            <Button
              kind="secondary"
              title={cooldown ? `${cooldown} 秒后重发` : '发送验证码'}
              disabled={cooldown > 0 || !emailEnabled || busy}
              busy={sending}
              onPress={() => {
                setSending(true);
                setError('');
                void (async () => {
                  validate();
                  const result = await sendCode(
                    email.trim(),
                    mode === 'register'
                      ? 'register'
                      : mode === 'reset'
                      ? 'reset'
                      : 'login',
                  );
                  setDeadline(Date.now() + (result.cooldown || 60) * 1000);
                  toast('验证码已发送，请查看邮箱');
                })()
                  .catch(e => setError(e.message))
                  .finally(() => setSending(false));
              }}
            />
          </>
        )}
        {mode !== 'code' && (
          <>
            <Field
              label={mode === 'password' ? '密码' : '设置密码'}
              hint={mode === 'password' ? undefined : '8–72 位，包含字母和数字'}
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType={mode === 'password' ? 'go' : 'next'}
              onSubmitEditing={
                mode === 'password'
                  ? () => {
                      void submit();
                    }
                  : undefined
              }
              value={password}
              error={fieldErrors.password}
              onChangeText={value => {
                setPassword(value);
                setFieldErrors(old => ({...old, password: ''}));
              }}
              secureTextEntry={!visible}
              autoComplete={
                mode === 'password' ? 'current-password' : 'new-password'
              }
              editable={!busy}
            />
            <Pressable
              accessibilityRole="checkbox"
              accessibilityState={{checked: visible}}
              onPress={() => setVisible(!visible)}
              style={{minHeight: 44, justifyContent: 'center'}}>
              <Text style={s.muted}>{visible ? '隐藏密码' : '显示密码'}</Text>
            </Pressable>
          </>
        )}
        {(mode === 'register' || mode === 'reset') && (
          <Field
            label="再次输入密码"
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete="new-password"
            returnKeyType="go"
            onSubmitEditing={() => {
              void submit();
            }}
            value={confirmation}
            error={fieldErrors.confirmation}
            onChangeText={value => {
              setConfirmation(value);
              setFieldErrors(old => ({...old, confirmation: ''}));
            }}
            secureTextEntry={!visible}
            editable={!busy}
          />
        )}
        <View style={s.row}>
          <Pressable
            accessibilityRole="checkbox"
            accessibilityLabel="同意服务与隐私说明"
            accessibilityState={{checked: agreed}}
            onPress={() => setAgreed(!agreed)}
            style={{
              minWidth: 44,
              minHeight: 44,
              alignItems: 'center',
              justifyContent: 'center',
            }}>
            <Text style={{fontSize: 22, color: c.green}}>
              {agreed ? '☑' : '□'}
            </Text>
          </Pressable>
          <Pressable onPress={() => setLegal(true)} style={{flex: 1}}>
            <Text style={s.muted}>
              我已阅读并同意<Text style={{color: c.green}}>服务与隐私说明</Text>
            </Text>
          </Pressable>
        </View>
        <ErrorNotice message={error} />
        <Button
          title={
            mode === 'register'
              ? '注册并开始使用'
              : mode === 'reset'
              ? '重设密码'
              : '登录译言'
          }
          busy={busy}
          onPress={() => {
            void submit();
          }}
        />
        <View style={s.spread}>
          <Button
            compact
            kind="secondary"
            title={mode === 'password' ? '验证码登录' : '密码登录'}
            onPress={() =>
              switchMode(mode === 'password' ? 'code' : 'password')
            }
            disabled={busy}
          />
          <Pressable
            disabled={busy}
            onPress={() => switchMode('reset')}
            accessibilityRole="button"
            style={{padding: 10, minHeight: 48, justifyContent: 'center'}}>
            <Text style={s.muted}>忘记密码</Text>
          </Pressable>
        </View>
      </View>
      <Button
        kind="secondary"
        title="连接设置"
        onPress={() => setServer(true)}
      />
      <Text style={[s.muted, {textAlign: 'center'}]}>
        只使用麦克风，不采集系统与通话音频
      </Text>
      <ServerSheet
        visible={server}
        close={() => setServer(false)}
        saved={load}
      />
      <Privacy visible={legal} close={() => setLegal(false)} />
    </Page>
  );
}
export function Privacy({
  visible,
  close,
}: {
  visible: boolean;
  close: () => void;
}) {
  return (
    <Sheet title="服务与隐私说明" visible={visible} close={close}>
      <Text style={s.heading}>你决定何时开始，也能随时停止</Text>
      <Text style={s.body}>
        实时翻译只采集麦克风。音频会发送到你连接的译言后端，由腾讯云完成语音识别，并由后端配置的翻译服务处理文字。手机不保存原始录音。
      </Text>
      <Text style={s.body}>
        普通模式离开 App
        会暂停麦克风。主动开启悬浮字幕后，后台翻译会显示常驻通知，可从通知或悬浮窗停止。不会申请屏幕录制、通话记录或系统音频权限。
      </Text>
      <Text style={s.body}>
        文字、字幕、收藏与术语存储在所连接的服务上，可在资料库删除。图片与文件仅在你选择并提交后上传。请在录入他人谈话前获得对方同意。
      </Text>
      <Text style={s.body}>
        机器翻译可能存在遗漏或错误；重要内容请核对原文。此版本尚未提供付费服务。使用前请确认服务地址可信。
      </Text>
    </Sheet>
  );
}
