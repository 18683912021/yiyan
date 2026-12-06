import React, {useEffect, useRef, useState} from 'react';
import {
  Alert,
  FlatList,
  Linking,
  Modal,
  Pressable,
  Text,
  View,
  ScrollView,
  Platform,
} from 'react-native';
import {SafeAreaView} from 'react-native-safe-area-context';
import {api} from '../api/client';
import {useLayout} from './layout';
import {native} from '../native/mobile';
import {activeStates, busyStates, live, useLive} from '../translation/live';
import {Segment, subtitleTranslation} from '../translation/types';
import {
  Button,
  Choice,
  ErrorNotice,
  Header,
  LanguagePair,
  Sheet,
  ToastLayer,
  c,
  s,
  useToast,
} from './kit';
const statusLabel: Record<string, string> = {
  idle: '准备好，就开始',
  preparing: '正在连接翻译服务',
  live: '正在聆听',
  pausing: '正在暂停',
  paused: '麦克风已暂停',
  resuming: '正在恢复',
  draining: '正在保存最后几句',
  completed: '本次翻译已结束',
  closed: '本机会话已关闭',
  interrupted: '麦克风已关闭',
};
export function LiveScreen() {
  const state = useLive();
  const layout = useLayout();
  const {compact, landscape} = layout;
  const [source, setSource] = useState('zh');
  const [target, setTarget] = useState('en');
  const [supported, setSupported] = useState<string[]>();
  const [glossaries, setGlossaries] = useState<Record<string, string>>({
    '': '不使用术语本',
  });
  const [glossary, setGlossary] = useState('');
  const [settingsError, setSettingsError] = useState('');
  const [full, setFull] = useState(false);
  const [settings, setSettings] = useState(false);
  const [font, setFont] = useState(26);
  const [bilingual, setBilingual] = useState(true);
  const [follow, setFollow] = useState(true);
  const list = useRef<FlatList<Segment>>(null);
  const toast = useToast();
  const locked = activeStates.has(state.status);
  const busy = busyStates.has(state.status);
  useEffect(() => {
    void api
      .get<any>('/api/translation/capabilities', true)
      .then(result => setSupported(result.languages))
      .catch(() => {});
    void native
      .get('live_preferences')
      .then(raw => {
        if (raw) {
          const prefs = JSON.parse(raw);
          setSource(prefs.source || 'zh');
          setTarget(prefs.target || 'en');
          setFont(prefs.font || 26);
          setBilingual(prefs.bilingual !== false);
        }
      })
      .catch(() => {});
  }, []);
  useEffect(() => {
    if (!locked)
      void native
        .set(
          'live_preferences',
          JSON.stringify({source, target, font, bilingual}),
        )
        .catch(() => {});
  }, [source, target, font, bilingual, locked]);
  useEffect(() => {
    if (settings)
      void api
        .get<any>('/api/glossaries', true)
        .then(result =>
          setGlossaries({
            '': '不使用术语本',
            ...Object.fromEntries(result.items.map((x: any) => [x.id, x.name])),
          }),
        )
        .catch(e => toast(e.message));
  }, [settings, toast]);
  const readable = bilingual ? state.segments : state.segments.filter(
    item => subtitleTranslation(item) || item.translation_state === 'error',
  );
  const lyricsSegments = readable.length ? readable : state.segments.slice(-1);
  const last = lyricsSegments[lyricsSegments.length - 1];
  const lastTarget = last && subtitleTranslation(last);
  useEffect(() => {
    if (state.overlay)
      native.updateOverlay(
        last?.source_text || '正在聆听…',
        lastTarget ||
          (last?.source_text ? '正在翻译…' : '等你说第一句话'),
        font,
        bilingual,
      );
  }, [
    last?.source_text,
    lastTarget,
    font,
    bilingual,
    state.overlay,
  ]);
  const controls = (
    <View style={{gap: 10}}>
      <View style={s.row}>
        {!locked ? (
          <View style={{flex: 1}}>
            <Button
              title={
                ['completed', 'closed'].includes(state.status)
                  ? '开始新的翻译'
                  : '开启麦克风翻译'
              }
              onPress={() => {
                setFollow(true);
                void live.start(source, target, glossary);
              }}
            />
          </View>
        ) : (
          <>
            <View style={{flex: 1}}>
              <Button
                title={
                  state.status === 'live'
                    ? '暂停'
                    : state.status === 'interrupted'
                    ? '重新连接并继续'
                    : '继续翻译'
                }
                busy={busy}
                onPress={() => {
                  void (state.status === 'live' ? live.pause() : live.resume());
                }}
              />
            </View>
            <Button
              title="结束"
              kind="secondary"
              disabled={busy}
              onPress={() => {
                void live.stop();
              }}
            />
          </>
        )}
      </View>
      {state.status === 'interrupted' && !busy && (
        <Button
          title="关闭本次会话"
          kind="secondary"
          onPress={() =>
            Alert.alert(
              '关闭本机会话',
              '麦克风会保持关闭。服务器已经收到的字幕仍保留，可在资料库核对。',
              [
                {text: '取消', style: 'cancel'},
                {
                  text: '关闭会话',
                  onPress: () => {
                    void live.closeLocal();
                  },
                },
              ],
            )
          }
        />
      )}
      {!landscape && (
        <Text style={[s.muted, {textAlign: 'center', fontSize: 11}]}>
          {state.overlay
            ? '悬浮字幕已开启 · 通知或悬浮窗可停止麦克风'
            : '仅采集麦克风 · 离开 App 自动暂停 · 不保存录音'}
        </Text>
      )}
    </View>
  );
  const lyrics = (
    <FlatList
      ref={list}
      style={{flex: 1, minHeight: 0}}
      removeClippedSubviews={false}
      data={lyricsSegments}
      keyExtractor={item => item.segment_id}
      onScrollBeginDrag={() => setFollow(false)}
      onContentSizeChange={() => {
        if (follow) list.current?.scrollToEnd({animated: false});
      }}
      contentContainerStyle={{
        paddingHorizontal: layout.gutter,
        paddingTop: compact ? 16 : 28,
        paddingBottom: compact ? 16 : 36,
        flexGrow: 1,
        gap: 28,
      }}
      ListEmptyComponent={
        <View style={{flex: 1, justifyContent: 'center', gap: 14}}>
          <Text
            style={{
              fontSize: full ? 30 : 24,
              lineHeight: 38,
              color: c.green,
              fontWeight: '600',
            }}>
            {state.status === 'live' ? '正在听你说…' : '让对话自然发生。'}
          </Text>
          <Text style={s.muted}>
            {state.status === 'live'
              ? '靠近麦克风说话，原文和译文会随语音更新。'
              : '按下开始，原文与译文会像歌词一样，跟着声音逐句展开。'}
          </Text>
        </View>
      }
      renderItem={({item, index}) => {
        const current = index === lyricsSegments.length - 1;
        const targetText = subtitleTranslation(item);
        return (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${item.source_text}。${
              targetText || '正在翻译'
            }`}
            accessibilityHint="长按可复制或收藏这句字幕"
            onLongPress={() =>
              Alert.alert('这句字幕', item.source_text, [
                {
                  text: '复制双语',
                  onPress: () => {
                    void native
                      .copy(item.source_text + '\n' + targetText)
                      .then(() => toast('已复制'));
                  },
                },
                ...(item.translation_state === 'done' ? [{
                  text: '收藏',
                  onPress: () => {
                    void api
                      .post(
                        '/api/workspace/phrases',
                        {
                          source_text: item.source_text,
                          translation_text: item.translation_text,
                          source_language: item.source_language,
                          target_language: item.target_language,
                          note: '',
                          session_id: item.session_id,
                          segment_id: item.segment_id,
                        },
                        true,
                      )
                      .then(() => toast('已加入收藏'))
                      .catch(e => toast(e.message));
                  },
                }] : []),
                {text: '取消', style: 'cancel'},
              ])
            }
            style={({pressed}) => ({
              gap: 9,
              opacity: pressed ? 0.65 : current ? 1 : 0.7,
            })}>
            {bilingual && (
              <Text
                style={{
                  fontSize: full ? font - 4 : 17,
                  lineHeight: full ? font + 7 : 27,
                  color: c.muted,
                }}>
                {item.source_text || '正在识别…'}
              </Text>
            )}
            <Text
              style={{
                fontSize: full ? font : 24,
                lineHeight: (full ? font : 24) * 1.5,
                fontWeight: current ? '600' : '400',
                color: c.green,
              }}>
              {targetText ||
                (item.translation_state === 'error' ? '这句翻译未完成' : '…')}
            </Text>
            {targetText !== item.translation_text && <Text style={s.muted}>同传预览</Text>}
            {item.translation_state === 'error' && item.can_retry && (
              <Button
                compact
                title="重试这句"
                kind="secondary"
                onPress={() => {
                  void api
                    .post(
                      `/api/translation/sessions/${item.session_id}/segments/${item.segment_id}/retry`,
                      {},
                      true,
                    )
                    .catch(e => toast(e.message));
                }}
              />
            )}
          </Pressable>
        );
      }}
    />
  );
  const body = (
    <View style={{flex: 1, minHeight: 0}}>
      {lyrics}
      {state.segments.length > 0 && follow && !full && (
        <Text
          style={[
            s.muted,
            {textAlign: 'center', fontSize: 11, paddingBottom: 8},
          ]}>
          长按字幕可复制或收藏
        </Text>
      )}
      {!follow && (
        <View style={{alignSelf: 'center', paddingBottom: 8}}>
          <Button
            title="↓ 回到最新"
            kind="secondary"
            onPress={() => {
              setFollow(true);
              list.current?.scrollToEnd({animated: true});
            }}
          />
        </View>
      )}
    </View>
  );
  const statusBar = (
    <View style={s.spread}>
      <View style={[s.row, {flex: 1, minWidth: 0}]}>
        <View
          style={{
            width: 26,
            height: 26,
            alignItems: 'center',
            justifyContent: 'center',
          }}>
          <View
            style={{
              width: 8 + state.level * 18,
              height: 8 + state.level * 18,
              borderRadius: 20,
              backgroundColor: state.status === 'live' ? c.green : c.muted,
            }}
          />
        </View>
        <Text
          accessibilityLiveRegion="polite"
          style={[s.muted, {flexShrink: 1}]}>
          {statusLabel[state.status]}
        </Text>
      </View>
      <Pressable
        accessibilityRole="button"
        onPress={() => setFull(true)}
        style={({pressed}) => ({
          minHeight: 48,
          paddingHorizontal: 6,
          justifyContent: 'center',
          opacity: pressed ? 0.6 : 1,
        })}>
        <Text style={{color: c.green, fontSize: 14}}>全屏字幕 ↗</Text>
      </Pressable>
    </View>
  );
  return (
    <View style={[s.page, landscape && {flexDirection: 'row'}]}>
      <View
        style={
          landscape
            ? {width: Math.min(320, layout.width * 0.48)}
            : {maxHeight: layout.height * 0.45, flexGrow: 0}
        }>
        <ScrollView
          style={{flexShrink: 1}}
          contentContainerStyle={{
            padding: layout.gutter,
            paddingVertical: compact ? 10 : 18,
            gap: compact ? 8 : 14,
          }}>
          <View style={s.spread}>
            <Header
              title="实时翻译"
              subtitle={compact ? undefined : '在场的声音，眼前的理解'}
            />
            <Button
              title="设置"
              kind="secondary"
              compact
              onPress={() => {
                setSettingsError('');
                setSettings(true);
              }}
            />
          </View>
          <LanguagePair
            source={source}
            target={target}
            setSource={setSource}
            setTarget={setTarget}
            disabled={locked}
            supported={supported}
          />
          {!landscape && statusBar}
          <ErrorNotice message={state.error} />
          {state.error.includes('权限') && (
            <Button
              title="打开系统权限设置"
              kind="secondary"
              onPress={() => {
                void Linking.openSettings();
              }}
            />
          )}
        </ScrollView>
        {landscape && (
          <View style={{paddingHorizontal: layout.gutter, paddingVertical: 8}}>
            {controls}
          </View>
        )}
      </View>
      <View
        style={{
          flex: 1,
          minHeight: 80,
          marginHorizontal: landscape ? 8 : layout.gutter,
          borderRadius: 24,
          backgroundColor: '#EDF0E8',
          overflow: 'hidden',
        }}>
        {landscape && <View style={{paddingHorizontal: 12}}>{statusBar}</View>}
        {!full && body}
      </View>
      <View
        style={{
          paddingHorizontal: layout.gutter,
          paddingVertical: compact ? 10 : 16,
          display: landscape ? 'none' : 'flex',
        }}>
        {controls}
      </View>
      <Modal
        visible={full}
        animationType="slide"
        supportedOrientations={[
          'portrait',
          'landscape-left',
          'landscape-right',
        ]}
        onRequestClose={() => setFull(false)}>
        <SafeAreaView style={[s.page, {backgroundColor: '#EDF0E8'}]}>
          <View
            style={[
              s.spread,
              {paddingHorizontal: layout.gutter, paddingVertical: 8},
            ]}>
            <Text style={[s.label, {flex: 1}]}>
              {statusLabel[state.status]}
            </Text>
            <Button
              title="收起"
              compact
              kind="secondary"
              onPress={() => setFull(false)}
            />
          </View>
          {full && body}
          <ToastLayer />
          <View style={{padding: layout.gutter, paddingVertical: 8, gap: 8}}>
            <View style={[s.row, {flexWrap: 'wrap'}]}>
              <Button
                compact
                title="字小一点"
                kind="secondary"
                disabled={font <= 22}
                onPress={() => setFont(font - 2)}
              />
              <Button
                compact
                title="字大一点"
                kind="secondary"
                disabled={font >= 40}
                onPress={() => setFont(font + 2)}
              />
              <Button
                compact
                title={bilingual ? '仅译文' : '显示双语'}
                kind="secondary"
                onPress={() => setBilingual(!bilingual)}
              />
            </View>
            {controls}
          </View>
        </SafeAreaView>
      </Modal>
      <Sheet
        title="字幕与翻译设置"
        visible={settings}
        close={() => setSettings(false)}>
        <ErrorNotice message={settingsError} />
        {Platform.OS === 'android' && state.status !== 'live' && (
          <Text style={s.muted}>
            请先返回字幕页面开始或继续翻译，再开启悬浮字幕。
          </Text>
        )}
        <Choice
          label="术语本"
          value={glossary}
          items={glossaries}
          disabled={locked}
          onChange={setGlossary}
        />
        <Text style={s.muted}>
          专业词汇优先使用术语本中的译法。开始翻译后，语言和术语本锁定到本次会话结束。
        </Text>
        <Button
          kind="secondary"
          title={bilingual ? '切换为仅显示译文' : '切换为双语字幕'}
          onPress={() => setBilingual(!bilingual)}
        />
        {Platform.OS === 'android' ? (
          <>
            <Text style={s.heading}>像歌词一样的悬浮字幕</Text>
            <Text style={s.body}>
              开启后可在其他应用上方查看字幕，拖动顶部移动位置。后台仅使用麦克风，并显示可停止的常驻通知；来电或麦克风被占用时暂停。
            </Text>
            <Button
              title={state.overlay ? '关闭悬浮字幕' : '开启悬浮字幕'}
              disabled={state.status !== 'live'}
              onPress={() => {
                void live
                  .overlay(!state.overlay)
                  .then(() => {
                    toast(
                      state.overlay ? '已关闭悬浮字幕' : '已开启，可拖动字幕窗',
                    );
                    setSettings(false);
                  })
                  .catch(e => setSettingsError(e.message));
              }}
            />
          </>
        ) : (
          <>
            <Text style={s.heading}>专注阅读的全屏字幕</Text>
            <Text style={s.body}>
              iOS 使用 App 内的全屏字幕。离开
              App、锁屏或来电时会暂停麦克风，返回后手动继续。
            </Text>
            <Button
              title="打开全屏字幕"
              onPress={() => {
                setSettings(false);
                setFull(true);
              }}
            />
          </>
        )}
      </Sheet>
    </View>
  );
}
