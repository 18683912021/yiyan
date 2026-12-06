import React, {useEffect, useState} from 'react';
import {Alert, Linking, Platform, Text, View} from 'react-native';
import {getProfile, updateProfile} from '../api/auth';
import {api} from '../api/client';
import {API_BASE} from '../config';
import {Privacy, ServerSheet} from './Auth';
import {
  Brand,
  Button,
  ErrorNotice,
  Field,
  Header,
  Page,
  Sheet,
  s,
  useToast,
} from './kit';
import {activeStates, useLive} from '../translation/live';
export function Profile({
  email,
  logout,
}: {
  email: string;
  logout: () => Promise<void>;
}) {
  const [profile, setProfile] = useState<any>();
  const [name, setName] = useState('');
  const [edit, setEdit] = useState(false);
  const [privacy, setPrivacy] = useState(false);
  const [server, setServer] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [check, setCheck] = useState<any>();
  const state = useLive();
  const active = activeStates.has(state.status);
  const toast = useToast();
  useEffect(() => {
    void getProfile()
      .then(data => {
        setProfile(data.user);
        setName(data.user.name);
      })
      .catch(e => setError(e.message));
  }, []);
  return (
    <Page header={<Header title="我的" subtitle="按自己的习惯，使用译言" />}>
      <View style={s.card}>
        <Brand />
        <Text style={s.heading}>{profile?.name || '译言用户'}</Text>
        <Text selectable style={s.muted}>
          {email}
        </Text>
        <Button
          title="修改昵称"
          kind="secondary"
          onPress={() => {
            setName(profile?.name || '');
            setEdit(true);
          }}
        />
      </View>
      <View style={s.card}>
        <Text style={s.heading}>服务连接</Text>
        <Text selectable style={s.muted}>
          {API_BASE}/api
        </Text>
        <Button
          title="检查翻译服务"
          kind="secondary"
          busy={busy}
          onPress={() => {
            setBusy(true);
            setError('');
            void api
              .post('/api/translation/preflight?force=true', {}, true, {
                timeoutMs: 30000,
              })
              .then(setCheck)
              .catch(e => setError(e.message))
              .finally(() => setBusy(false));
          }}
        />
        {check && (
          <>
            <Text style={s.body}>语音识别：{check.asr?.message}</Text>
            <Text style={s.body}>文字翻译：{check.translation?.message}</Text>
          </>
        )}
        <Button
          title="切换服务地址"
          kind="secondary"
          disabled={active}
          onPress={() =>
            Alert.alert(
              '切换服务',
              '切换后将退出当前账号，请使用新服务的账号登录。',
              [
                {text: '取消', style: 'cancel'},
                {text: '继续', onPress: () => setServer(true)},
              ],
            )
          }
        />
      </View>
      <View style={s.card}>
        <Text style={s.heading}>麦克风与字幕</Text>
        <Text style={s.body}>
          {Platform.OS === 'ios'
            ? '使用 App 内全屏字幕，支持字号与双语切换。离开 App、锁屏、来电或麦克风被占用时暂停，返回后手动继续。'
            : '普通模式切到后台自动暂停。主动开启悬浮字幕后可在其他应用上方阅读，并显示可停止的通知。锁屏、通话或麦克风占用时暂停，不自动恢复。'}
        </Text>
        <Text style={s.muted}>
          手机只采集麦克风，不采集系统播放或通话音频。手机不保存原始录音。
        </Text>
        <Button
          title="系统权限设置"
          kind="secondary"
          onPress={() => {
            void Linking.openSettings();
          }}
        />
      </View>
      <Button
        title="服务与隐私说明"
        kind="secondary"
        onPress={() => setPrivacy(true)}
      />
      <Button
        title="退出登录"
        kind="danger"
        disabled={active}
        onPress={() =>
          Alert.alert(
            '退出登录',
            '将清除本机登录状态和文字草稿，服务器上的资料仍保留。',
            [
              {text: '取消', style: 'cancel'},
              {
                text: '退出',
                onPress: () => {
                  void logout().catch(e => setError(e.message));
                },
              },
            ],
          )
        }
      />
      {active && (
        <Text style={s.muted}>请先结束实时翻译，再切换服务或退出账号。</Text>
      )}
      <ErrorNotice message={error} />
      <Text style={[s.muted, {textAlign: 'center'}]}>
        译言 {Platform.OS === 'ios' ? 'iOS' : 'Android'} · 0.3.3{'\n'}
        与桌面端同步，按手机的方式使用。
      </Text>
      <Sheet
        visible={edit}
        title="修改昵称"
        close={() => setEdit(false)}
        dismissDisabled={busy}>
        <Field
          label="昵称"
          value={name}
          onChangeText={setName}
          maxLength={40}
        />
        <Button
          title="保存"
          busy={busy}
          disabled={!name.trim()}
          onPress={() => {
            setBusy(true);
            void updateProfile({name: name.trim()})
              .then(data => {
                setProfile(data.user);
                setEdit(false);
                toast('昵称已更新');
              })
              .catch(e => toast(e.message))
              .finally(() => setBusy(false));
          }}
        />
      </Sheet>
      <Privacy visible={privacy} close={() => setPrivacy(false)} />
      <ServerSheet
        visible={server}
        close={() => setServer(false)}
        saved={() => {
          void logout().catch(e => setError(e.message));
        }}
      />
    </Page>
  );
}
