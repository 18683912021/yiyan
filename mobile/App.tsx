import React, {useCallback, useEffect, useState} from 'react';
import {
  ActivityIndicator,
  BackHandler,
  Keyboard,
  Pressable,
  Platform,
  StatusBar,
  Text,
  View,
} from 'react-native';
import {SafeAreaProvider, SafeAreaView} from 'react-native-safe-area-context';
import {ApiError, onExpired} from './src/api/client';
import {verify} from './src/api/auth';
import {loadServer} from './src/config';
import {native} from './src/native/mobile';
import {live, useLive} from './src/translation/live';
import {Auth, ServerSheet} from './src/ui/Auth';
import {LiveScreen} from './src/ui/Live';
import {useLayout} from './src/ui/layout';
import {TextTranslation, TextSeed} from './src/ui/TextTranslation';
import {Library} from './src/ui/Library';
import {Profile} from './src/ui/Profile';
import {Brand, Button, ErrorNotice, FeedbackProvider, c, s} from './src/ui/kit';
const tabs = {live: '实时', text: '文字', library: '资料库', profile: '我的'};
type Tab = keyof typeof tabs;
function Workspace({
  email,
  logout,
}: {
  email: string;
  logout: () => Promise<void>;
}) {
  const layout = useLayout();
  const [tab, setTab] = useState<Tab>('live');
  const [libraryVisited, setLibraryVisited] = useState(false);
  const [seed, setSeed] = useState<TextSeed>();
  const [keyboard, setKeyboard] = useState(false);
  const state = useLive();
  useEffect(() => {
    const show = Keyboard.addListener(
      Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow',
      () => setKeyboard(true),
    );
    const hide = Keyboard.addListener(
      Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide',
      () => setKeyboard(false),
    );
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (tab !== 'live') {
        setTab('live');
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [tab]);
  return (
    <View style={s.page}>
      {!keyboard && tab !== 'live' && state.status === 'live' && (
        <Pressable
          accessibilityRole="button"
          onPress={() => setTab('live')}
          style={{backgroundColor: c.green, padding: 13}}>
          <Text style={{color: '#FFF', textAlign: 'center'}}>
            ● 麦克风翻译中　返回字幕 ›
          </Text>
        </Pressable>
      )}
      <View style={{flex: 1, display: tab === 'live' ? 'flex' : 'none'}}>
        <LiveScreen />
      </View>
      <View style={{flex: 1, display: tab === 'text' ? 'flex' : 'none'}}>
        <TextTranslation email={email} seed={seed} />
      </View>
      {(libraryVisited || tab === 'library') && (
        <View style={{flex: 1, display: tab === 'library' ? 'flex' : 'none'}}>
          <Library
            active={tab === 'library'}
            translate={next => {
              setSeed(next);
              setTab('text');
            }}
          />
        </View>
      )}
      {tab === 'profile' && <Profile email={email} logout={logout} />}
      {!keyboard && (
        <View
          style={{
            flexDirection: 'row',
            paddingTop: 8,
            paddingBottom: 5,
            backgroundColor: c.bg,
            borderTopWidth: 1,
            borderColor: c.line,
          }}>
          {Object.entries(tabs).map(([key, label]) => (
            <Pressable
              key={key}
              accessibilityRole="tab"
              accessibilityLabel={label}
              accessibilityState={{selected: key === tab}}
              onPress={() => {
                if (key === 'library') setLibraryVisited(true);
                setTab(key as Tab);
              }}
              style={({pressed}) => ({
                flex: 1,
                backgroundColor: pressed ? c.soft : 'transparent',
                minHeight: layout.landscape ? 44 : 58,
                flexDirection: layout.landscape ? 'row' : 'column',
                justifyContent: 'center',
                alignItems: 'center',
                gap: 5,
              })}>
              <TabIcon name={key} active={key === tab} />
              <Text
                style={{
                  fontSize: 11,
                  fontWeight: key === tab ? '700' : '400',
                  color: key === tab ? c.green : c.muted,
                }}>
                {label}
              </Text>
            </Pressable>
          ))}
        </View>
      )}
    </View>
  );
}
function TabIcon({name, active}: {name: string; active: boolean}) {
  const color = active ? c.green : c.muted;
  return (
    <View
      style={{
        height: 25,
        width: 30,
        alignItems: 'center',
        justifyContent: 'center',
      }}>
      {name === 'live' ? (
        <View style={{flexDirection: 'row', alignItems: 'center', gap: 3}}>
          {[9, 18, 24, 15, 8].map((height, i) => (
            <View
              key={i}
              style={{
                height,
                width: 2,
                borderRadius: 2,
                backgroundColor: color,
              }}
            />
          ))}
        </View>
      ) : name === 'text' ? (
        <View
          style={{
            width: 26,
            height: 22,
            borderRadius: 5,
            borderWidth: 1.5,
            borderColor: color,
            alignItems: 'center',
            justifyContent: 'center',
          }}>
          <Text style={{fontSize: 13, color, fontWeight: '600'}}>文</Text>
        </View>
      ) : name === 'library' ? (
        <View style={{flexDirection: 'row', gap: 3}}>
          {[0, 1, 2].map(i => (
            <View
              key={i}
              style={{
                width: 6,
                height: 22,
                borderWidth: 1.5,
                borderColor: color,
                borderRadius: 2,
                transform: [{rotate: i === 2 ? '-12deg' : '0deg'}],
              }}
            />
          ))}
        </View>
      ) : (
        <View style={{alignItems: 'center', gap: 2}}>
          <View
            style={{
              width: 10,
              height: 10,
              borderRadius: 10,
              borderWidth: 1.5,
              borderColor: color,
            }}
          />
          <View
            style={{
              width: 22,
              height: 10,
              borderTopLeftRadius: 12,
              borderTopRightRadius: 12,
              borderWidth: 1.5,
              borderColor: color,
            }}
          />
        </View>
      )}
    </View>
  );
}
function Root() {
  const [email, setEmail] = useState<string | null>(null);
  const [checking, setChecking] = useState(true);
  const [error, setError] = useState('');
  const [server, setServer] = useState(false);
  const logout = useCallback(async () => {
    await live.dispose();
    const account = await native.get('account_email');
    await native.remove('auth_token');
    await native.remove('account_email');
    if (account) await native.remove('text_draft:' + account);
    setEmail(null);
    setError('');
  }, []);
  const boot = useCallback(async () => {
    setChecking(true);
    setError('');
    try {
      await loadServer();
      const token = await native.get('auth_token');
      if (token) {
        const result = await verify(token);
        await native.set('account_email', result.email);
        setEmail(result.email);
      } else setEmail(null);
    } catch (e) {
      if (e instanceof ApiError && [401, 403].includes(e.status))
        await logout();
      else setError((e as Error).message);
    } finally {
      setChecking(false);
    }
  }, [logout]);
  useEffect(() => {
    void boot();
    onExpired(() => {
      void logout().catch(() => setError('登录已失效，请重启后重新登录'));
    });
    return () => {
      onExpired();
      void live.dispose();
    };
  }, [boot, logout]);
  return (
    <SafeAreaView style={s.page} edges={['top', 'bottom', 'left', 'right']}>
      <StatusBar barStyle="dark-content" backgroundColor={c.bg} />
      {checking ? (
        <View
          style={{
            flex: 1,
            alignItems: 'center',
            justifyContent: 'center',
            gap: 24,
          }}>
          <Brand />
          <ActivityIndicator color={c.green} />
          <Text style={s.muted}>正在连接你的译言</Text>
        </View>
      ) : error && !email ? (
        <View style={[s.content, {flex: 1, justifyContent: 'center'}]}>
          <Brand />
          <Text style={s.heading}>暂时无法连接</Text>
          <ErrorNotice message={error} />
          <Text style={s.muted}>登录信息仍保留，网络恢复后可以重试。</Text>
          <Button
            title="重新连接"
            onPress={() => {
              void boot();
            }}
          />
          <Button
            title="检查服务地址"
            kind="secondary"
            onPress={() => setServer(true)}
          />
          <ServerSheet
            visible={server}
            close={() => setServer(false)}
            saved={() => {
              void logout().then(boot);
            }}
          />
        </View>
      ) : email ? (
        <Workspace key={email} email={email} logout={logout} />
      ) : (
        <Auth
          authenticated={() => {
            void boot();
          }}
        />
      )}
    </SafeAreaView>
  );
}
export default function App() {
  return (
    <SafeAreaProvider>
      <FeedbackProvider>
        <Root />
      </FeedbackProvider>
    </SafeAreaProvider>
  );
}
