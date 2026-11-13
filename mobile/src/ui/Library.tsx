import React, {useCallback, useEffect, useRef, useState} from 'react';
import {
  Alert,
  AppState,
  BackHandler,
  ActivityIndicator,
  FlatList,
  RefreshControl,
  Pressable,
  Text,
  View,
} from 'react-native';
import {api} from '../api/client';
import {native} from '../native/mobile';
import {useLayout} from './layout';
import {
  Segment,
  languages,
  operations,
  sessionStatus,
} from '../translation/types';
import {
  Button,
  Choice,
  Empty,
  ErrorNotice,
  Field,
  LanguagePair,
  Page,
  Sheet,
  c,
  s,
  useToast,
} from './kit';
import {SegmentCard} from './SegmentCard';
import type {TextSeed} from './TextTranslation';
const tabs = {
  sessions: '会话',
  records: '文字',
  phrases: '收藏',
  glossaries: '术语本',
  media: '音视频',
};
type Kind = keyof typeof tabs;
const endpoint = (kind: Kind) =>
  kind === 'sessions'
    ? '/api/translation/sessions'
    : kind === 'glossaries'
    ? '/api/glossaries'
    : '/api/workspace/' + kind;
export function Library({
  translate,
  active = true,
}: {
  translate: (seed: TextSeed) => void;
  active?: boolean;
}) {
  const layout = useLayout();
  const [kind, setKind] = useState<Kind>('sessions');
  const [items, setItems] = useState<any[]>([]);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(true);
  const [detailBusy, setDetailBusy] = useState(false);
  const [detailRevision, setDetailRevision] = useState(0);
  const [segmentQuery, setSegmentQuery] = useState('');
  const [actions, setActions] = useState(false);
  const detailGeneration = useRef(0);
  const [paging, setPaging] = useState(false);
  const pagingFailed = useRef(false);
  const listInFlight = useRef(false);
  const detailList = useRef<FlatList<any>>(null);
  const list = useRef<FlatList<any>>(null);
  const listOffset = useRef(0);
  const [error, setError] = useState('');
  const [cursor, setCursor] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const [detail, setDetail] = useState<any>(null);
  const [segments, setSegments] = useState<Segment[]>([]);
  const [segmentCursor, setSegmentCursor] = useState<string | null>(null);
  const [edit, setEdit] = useState<'name' | 'note' | 'entry' | 'create' | null>(
    null,
  );
  const [value, setValue] = useState('');
  const [term, setTerm] = useState('');
  const [source, setSource] = useState('zh');
  const [target, setTarget] = useState('en');
  const [editingEntry, setEditingEntry] = useState<string | null>(null);
  const [upload, setUpload] = useState(false);
  const [saving, setSaving] = useState(false);
  const [exportSource, setExportSource] = useState('mic');
  const generation = useRef(0);
  const toast = useToast();
  const page = useRef({count: items.length, cursor});
  page.current = {count: items.length, cursor};
  const cancel = useCallback(() => {
    generation.current += 1;
  }, []);
  const load = useCallback(
    async (append = false, quiet = false) => {
      if (quiet && listInFlight.current) return;
      const stamp = ++generation.current;
      listInFlight.current = true;
      if (!quiet) {
        setBusy(true);
        setPaging(append);
      }
      pagingFailed.current = false;
      setError('');
      const params = new URLSearchParams({
        q: query,
        offset: append ? String(page.current.count) : '0',
        ...(kind === 'media' ? {compact: 'true'} : {}),
      });
      if (append && page.current.cursor)
        params.append('cursor', page.current.cursor);
      try {
        let data = await api.get<any>(endpoint(kind) + '?' + params, true);
        if (quiet && kind === 'media') {
          const collected = [...data.items];
          while (data.has_more && collected.length < page.current.count) {
            data = await api.get<any>(
              `${endpoint(kind)}?compact=true&offset=${collected.length}`,
              true,
            );
            if (stamp !== generation.current) return;
            collected.push(...data.items);
          }
          data = {...data, items: collected};
        }
        if (stamp !== generation.current) return;
        setItems(previous =>
          append
            ? [
                ...previous,
                ...data.items.filter(
                  (row: any) =>
                    !previous.some(
                      old =>
                        (old.id || old.session_id) ===
                        (row.id || row.session_id),
                    ),
                ),
              ]
            : data.items,
        );
        setCursor(data.next_cursor || null);
        setMore(Boolean(data.has_more || data.next_cursor));
      } catch (e) {
        if (stamp === generation.current) {
          setError((e as Error).message);
          pagingFailed.current = append;
        }
      } finally {
        if (stamp === generation.current) {
          setBusy(false);
          setPaging(false);
          listInFlight.current = false;
        }
      }
    },
    [kind, query],
  );
  useEffect(() => {
    setItems([]);
    setCursor(null);
    setBusy(true);
    listOffset.current = 0;
    list.current?.scrollToOffset({offset: 0, animated: false});
    setMore(false);
    const timer = setTimeout(() => {
      void load();
    }, 250);
    return () => {
      clearTimeout(timer);
      cancel();
    };
  }, [load, cancel]);
  useEffect(() => {
    if (
      !active ||
      kind !== 'media' ||
      detail ||
      !items.some(
        x => !['done', 'error', 'cancelled'].includes(x.details?.state),
      )
    )
      return;
    const timer = setInterval(() => {
      if (AppState.currentState === 'active') void load(false, true);
    }, 4000);
    return () => clearInterval(timer);
  }, [active, kind, items, detail, load]);
  const back = useCallback(() => {
    detailGeneration.current++;
    setDetail(null);
    setDetailBusy(false);
    setError('');
    setActions(false);
    requestAnimationFrame(() =>
      list.current?.scrollToOffset({
        offset: listOffset.current,
        animated: false,
      }),
    );
  }, []);
  useEffect(() => {
    if (!detail || !active) return;
    const subscription = BackHandler.addEventListener(
      'hardwareBackPress',
      () => {
        back();
        return true;
      },
    );
    return () => subscription.remove();
  }, [detail, active, back]);
  useEffect(
    () => () => {
      detailGeneration.current++;
    },
    [],
  );
  async function open(item: any) {
    setError('');
    setActions(false);
    setSegmentQuery('');
    setSegments([]);
    setSegmentCursor(null);
    setExportSource(item.tracks?.[0]?.source || 'mic');
    const stamp = ++detailGeneration.current;
    setDetail(item);
    setDetailBusy(kind === 'media' || kind === 'sessions');
    if (kind !== 'media') return;
    try {
      const next = await api.get<any>(endpoint(kind) + '/' + item.id, true);
      if (stamp === detailGeneration.current) setDetail(next);
    } catch (e) {
      if (stamp === detailGeneration.current) setError((e as Error).message);
    } finally {
      if (stamp === detailGeneration.current) setDetailBusy(false);
    }
  }
  const sessionId = kind === 'sessions' ? detail?.session_id : undefined;
  useEffect(() => {
    if (!sessionId) return;
    const requests = detailGeneration;
    const stamp = ++detailGeneration.current;
    setDetailBusy(true);
    setSegments([]);
    setSegmentCursor(null);
    setError('');
    const timer = setTimeout(
      () => {
        void api
          .get<any>(
            `/api/translation/sessions/${sessionId}/segments?limit=30&q=${encodeURIComponent(
              segmentQuery.trim(),
            )}`,
            true,
          )
          .then(data => {
            if (stamp === detailGeneration.current) {
              setSegments(data.items);
              setSegmentCursor(data.next_cursor);
              detailList.current?.scrollToOffset({offset: 0, animated: false});
            }
          })
          .catch(e => {
            if (stamp === detailGeneration.current) setError(e.message);
          })
          .finally(() => {
            if (stamp === detailGeneration.current) setDetailBusy(false);
          });
      },
      segmentQuery ? 250 : 0,
    );
    return () => {
      clearTimeout(timer);
      requests.current++;
    };
  }, [sessionId, segmentQuery, detailRevision]);
  async function moreSegments() {
    if (!sessionId || !segmentCursor || detailBusy) return;
    const stamp = detailGeneration.current;
    setDetailBusy(true);
    setError('');
    try {
      const data = await api.get<any>(
        `/api/translation/sessions/${sessionId}/segments?limit=30&cursor=${encodeURIComponent(
          segmentCursor,
        )}&q=${encodeURIComponent(segmentQuery.trim())}`,
        true,
      );
      if (stamp === detailGeneration.current) {
        setSegments(prev => [
          ...prev,
          ...data.items.filter(
            (row: Segment) =>
              !prev.some(old => old.segment_id === row.segment_id),
          ),
        ]);
        setSegmentCursor(data.next_cursor);
      }
    } catch (e) {
      if (stamp === detailGeneration.current) setError((e as Error).message);
    } finally {
      if (stamp === detailGeneration.current) setDetailBusy(false);
    }
  }
  function remove(item: any) {
    Alert.alert(
      '删除' + tabs[kind],
      '删除后无法恢复，桌面端的同一条记录也会同步删除。',
      [
        {text: '取消', style: 'cancel'},
        {
          text: '删除',
          style: 'destructive',
          onPress: () => {
            void api
              .del(endpoint(kind) + '/' + (item.session_id || item.id), true)
              .then(() => {
                back();
                toast('已删除');
                void load();
              })
              .catch(e => {
                setError(e.message);
                toast(e.message);
              });
          },
        },
      ],
    );
  }
  async function save() {
    setSaving(true);
    setError('');
    try {
      if (edit === 'create') {
        if (!value.trim()) throw new Error('请输入术语本名称');
        await api.post('/api/glossaries', {name: value.trim()}, true);
      } else if (edit === 'entry') {
        if (!value.trim() || !term.trim()) throw new Error('请填写原文和译法');
        const url =
          `/api/glossaries/${detail.id}/entries` +
          (editingEntry ? '/' + editingEntry : '');
        const next = await (editingEntry ? api.patch : api.post)(
          url,
          {
            source_term: value.trim(),
            target_term: term.trim(),
            source_language: source,
            target_language: target,
            note: '',
          },
          true,
        );
        setDetail(next);
      } else if (edit === 'note') {
        const next = await api.patch(
          `/api/workspace/phrases/${detail.id}`,
          {note: value},
          true,
        );
        setDetail(next);
      } else if (edit === 'name') {
        if (!value.trim()) throw new Error('名称不能为空');
        const next = await api.patch(
          endpoint(kind) + '/' + (detail.session_id || detail.id),
          kind === 'sessions' ? {title: value.trim()} : {name: value.trim()},
          true,
        );
        setDetail(next);
      }
      setEdit(null);
      toast('已保存');
      await load();
    } catch (e) {
      setError((e as Error).message);
      toast((e as Error).message);
    } finally {
      setSaving(false);
    }
  }
  async function submitMedia() {
    setSaving(true);
    setError('');
    let file;
    try {
      file = await native.pick(['audio/*', 'video/*']);
      if (!file) return;
      if (file.size > 100 * 1024 * 1024)
        throw new Error('文件需小于 100 MB，时长不超过 20 分钟');
      const form = new FormData();
      form.append('file', {
        uri: file.uri,
        type: file.type,
        name: file.name,
      } as any);
      form.append('source_language', source);
      form.append('target_language', target);
      await api.upload('/api/workspace/media', form);
      setUpload(false);
      toast('已提交，可稍后回来查看结果');
      await load();
    } catch (e) {
      setError((e as Error).message);
      toast((e as Error).message);
    } finally {
      if (file) await native.discard(file.uri).catch(() => {});
      setSaving(false);
    }
  }
  const seed = (text: string, operation = 'translate', session?: string) => {
    setActions(false);
    translate({
      text,
      operation,
      source: session
        ? detail?.tracks?.[0]?.source_language || 'zh'
        : detail?.source_language || 'auto',
      target:
        detail?.target_language || detail?.tracks?.[0]?.target_language || 'zh',
      subtitle_format: detail?.details?.subtitle_format,
      session_id: session,
      nonce: Date.now(),
    });
  };
  const date = (value: string | number) => new Date(value).toLocaleString();
  const entries = (detail?.entries || []).filter((entry: any) =>
    `${entry.source_term} ${entry.target_term} ${entry.note || ''}`
      .toLowerCase()
      .includes(segmentQuery.trim().toLowerCase()),
  );
  const rows =
    kind === 'glossaries'
      ? items.filter(item =>
          (item.name || '').toLowerCase().includes(query.trim().toLowerCase()),
        )
      : items;
  const resultText = detail?.translation_text || detail?.output_text || '';
  const detailRows = !detail
    ? []
    : kind === 'sessions'
    ? segments
    : kind === 'glossaries'
    ? entries
    : [detail];
  const editAction = (mode: 'name' | 'entry' | 'note', initial = '') => {
    setActions(false);
    setValue(initial);
    setEdit(mode);
  };
  const editTerm = () => {
    setTerm('');
    setEditingEntry(null);
    editAction('entry');
  };
  const libraryActions = (
    <View style={s.row}>
      <Button
        title="刷新"
        kind="secondary"
        compact
        busy={busy && !paging}
        onPress={() => {
          void load();
        }}
      />
      {kind === 'glossaries' && (
        <Button
          title="新建"
          compact
          onPress={() => {
            setValue('');
            setEdit('create');
          }}
        />
      )}
      {kind === 'media' && (
        <Button
          title="导入"
          compact
          onPress={() => {
            setSource('zh');
            setTarget('en');
            setUpload(true);
          }}
        />
      )}
    </View>
  );
  const searchField =
    kind !== 'media' ? (
      <Field
        accessibilityLabel="搜索记录"
        placeholder={
          kind === 'glossaries' ? '搜索术语本名称' : '搜索原文、译文或标题'
        }
        value={query}
        onChangeText={setQuery}
        maxLength={200}
        returnKeyType="search"
      />
    ) : null;
  return (
    <Page
      scroll={false}
      header={
        detail ? (
          <>
            <View style={s.spread}>
              <Button title="返回" kind="secondary" compact onPress={back} />
              <Text
                numberOfLines={2}
                accessibilityRole="header"
                style={[s.heading, {flex: 1, fontSize: 17}]}>
                {detail.name || detail.title || '收藏表达'}
              </Text>
              <Button
                title="操作"
                kind="secondary"
                compact
                onPress={() => setActions(true)}
              />
            </View>
            {(kind === 'sessions' || kind === 'glossaries') && (
              <Field
                accessibilityLabel="搜索完整内容"
                placeholder={
                  kind === 'sessions'
                    ? '搜索整场会话的原文或译文'
                    : '搜索源词、译法或备注'
                }
                value={segmentQuery}
                onChangeText={setSegmentQuery}
                maxLength={200}
                returnKeyType="search"
              />
            )}
            {!layout.landscape && !layout.keyboard && (
              <Text style={s.muted}>
                {kind === 'sessions'
                  ? `${detail.segment_count} 句 · ${
                      segmentQuery ? '在完整会话中搜索' : '向下滚动查看字幕'
                    }`
                  : date(detail.created_at || Date.now())}
              </Text>
            )}
          </>
        ) : (
          <>
            {(!layout.keyboard || layout.landscape) && (
              <View style={s.spread}>
                {layout.landscape && searchField ? (
                  <View style={{flex: 1, minWidth: 0}}>{searchField}</View>
                ) : (
                  <Text
                    accessibilityRole="header"
                    style={[s.title, {fontSize: 23, flex: 1}]}>
                    资料库
                  </Text>
                )}
                {!layout.keyboard && libraryActions}
              </View>
            )}
            {!layout.keyboard && (
              <View style={{flexDirection: 'row', gap: 4}}>
                {Object.entries(tabs).map(([key, label]) => (
                  <Pressable
                    key={key}
                    accessibilityRole="tab"
                    accessibilityState={{selected: kind === key}}
                    onPress={() => {
                      if (key === kind) return;
                      cancel();
                      setItems([]);
                      setCursor(null);
                      setMore(false);
                      setBusy(true);
                      setKind(key as Kind);
                      setQuery('');
                    }}
                    style={({pressed}) => [
                      {
                        flex: 1,
                        minWidth: 0,
                        minHeight: 44,
                        paddingHorizontal: 3,
                        paddingVertical: 10,
                        alignItems: 'center',
                        justifyContent: 'center',
                        borderRadius: 10,
                      },
                      {opacity: pressed ? 0.7 : 1},
                      kind === key && {
                        backgroundColor: c.green,
                        borderColor: c.green,
                      },
                    ]}>
                    <Text style={{color: kind === key ? '#FFF' : c.ink}}>
                      {label}
                    </Text>
                  </Pressable>
                ))}
              </View>
            )}
            {!layout.landscape && searchField}
          </>
        )
      }>
      {!detail && (
        <FlatList
          ref={list}
          testID="library-list"
          removeClippedSubviews={false}
          style={{flex: 1}}
          data={rows}
          keyExtractor={item => item.id || item.session_id}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          contentContainerStyle={[
            s.content,
            {
              paddingTop: layout.landscape ? 8 : 12,
              gap: layout.landscape ? 8 : 18,
              flexGrow: 1,
            },
          ]}
          onScroll={event => {
            if (!detail) listOffset.current = event.nativeEvent.contentOffset.y;
          }}
          scrollEventThrottle={32}
          refreshControl={
            <RefreshControl
              refreshing={busy && !paging && items.length > 0}
              onRefresh={() => {
                void load();
              }}
              tintColor={c.green}
              colors={[c.green]}
            />
          }
          initialNumToRender={8}
          windowSize={7}
          ListHeaderComponent={
            !layout.landscape ? (
              <Text style={s.muted}>
                {busy
                  ? '正在更新记录…'
                  : `已加载 ${rows.length} 条${
                      more ? ' · 下方可继续加载' : ''
                    }`}
                {kind === 'media' ? ' · 任务在后台继续处理' : ''}
              </Text>
            ) : null
          }
          ListEmptyComponent={
            busy ? (
              <View style={{padding: 32, gap: 12, alignItems: 'center'}}>
                <ActivityIndicator color={c.green} />
                <Text style={s.muted}>正在读取资料库</Text>
              </View>
            ) : error ? null : (
              <Empty
                title={query.trim() ? '没有找到匹配的记录' : '这里还很安静'}
                text={
                  query.trim()
                    ? '试试更短的关键词，或清除搜索条件。'
                    : kind === 'sessions'
                    ? '完成一次实时翻译后，会自动保存在这里。'
                    : kind === 'glossaries'
                    ? '为常用专业词汇设定统一译法。'
                    : kind === 'media'
                    ? '点击右上角导入音频或视频，生成双语字幕。'
                    : '完成翻译或收藏表达后，可在这里找到。'
                }
              />
            )
          }
          renderItem={({item}) => (
            <Pressable
              key={item.id || item.session_id}
              onPress={() => {
                void open(item);
              }}
              style={({pressed}) => [
                s.card,
                layout.landscape && {padding: 12, gap: 6},
                pressed && {backgroundColor: c.soft, borderColor: c.green},
              ]}
              accessibilityRole="button">
              <View style={s.spread}>
                <Text
                  numberOfLines={layout.landscape ? 1 : 2}
                  style={[s.heading, {flex: 1, fontSize: 17}]}>
                  {item.name || item.title || item.source_text}
                </Text>
                <Text style={{color: c.muted}}>›</Text>
              </View>
              <Text numberOfLines={2} style={s.muted}>
                {kind === 'sessions'
                  ? `${sessionStatus[item.status] || item.status} · ${
                      item.segment_count
                    } 句`
                  : kind === 'glossaries'
                  ? `${item.entries?.length || 0} 个术语`
                  : kind === 'media'
                  ? `${mediaState(item.details?.state)} · ${
                      item.details?.progress || 0
                    }%`
                  : item.translation_text || item.output_text}
              </Text>
              {item.created_at && !layout.landscape && (
                <Text style={[s.muted, {fontSize: 11}]}>
                  {date(item.created_at)}
                </Text>
              )}
            </Pressable>
          )}
          ListFooterComponent={
            <View style={{gap: 12}}>
              <ErrorNotice message={error} />
              {!!error && (
                <Button
                  title="重试加载"
                  kind="secondary"
                  busy={busy}
                  onPress={() => {
                    void load(pagingFailed.current);
                  }}
                />
              )}
              {!busy && !rows.length && !!query.trim() && (
                <Button
                  title="清除搜索"
                  kind="secondary"
                  onPress={() => setQuery('')}
                />
              )}
              {more && !error && (
                <Button
                  title="加载更多"
                  kind="secondary"
                  busy={busy}
                  onPress={() => {
                    void load(true);
                  }}
                />
              )}
            </View>
          }
        />
      )}
      {detail && (
        <FlatList
          ref={detailList}
          testID="library-detail-list"
          removeClippedSubviews={false}
          key={detail.id || detail.session_id}
          style={{flex: 1}}
          data={detailRows}
          keyExtractor={item => item.segment_id || item.id || 'content'}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          contentContainerStyle={[s.content, {paddingTop: 12, flexGrow: 1}]}
          initialNumToRender={6}
          windowSize={7}
          ListEmptyComponent={
            detailBusy ? (
              <ActivityIndicator style={{padding: 30}} color={c.green} />
            ) : error ? null : (
              <Empty
                title={segmentQuery ? '没有匹配的内容' : '暂无内容'}
                text={
                  segmentQuery
                    ? '搜索覆盖全部记录，试试其他关键词。'
                    : '可以添加词条，或稍后刷新查看字幕。'
                }
              />
            )
          }
          renderItem={({item}) =>
            kind === 'sessions' ? (
              <SegmentCard
                segment={item}
                changed={value =>
                  setSegments(previous =>
                    previous.map(row =>
                      row.segment_id === value.segment_id ? value : row,
                    ),
                  )
                }
              />
            ) : kind === 'glossaries' ? (
              (() => {
                const entry = item;
                return (
                  <View key={entry.id} style={s.card}>
                    <Text style={s.muted}>
                      {languages[entry.source_language]} →{' '}
                      {languages[entry.target_language]}
                    </Text>
                    <Text style={s.heading}>{entry.source_term}</Text>
                    <Text style={s.body}>{entry.target_term}</Text>
                    <View style={s.row}>
                      <Button
                        title="编辑"
                        kind="secondary"
                        onPress={() => {
                          setValue(entry.source_term);
                          setTerm(entry.target_term);
                          setSource(entry.source_language);
                          setTarget(entry.target_language);
                          setEditingEntry(entry.id);
                          setEdit('entry');
                        }}
                      />
                      <Button
                        title="删除"
                        kind="danger"
                        onPress={() =>
                          Alert.alert('删除术语', entry.source_term, [
                            {text: '取消', style: 'cancel'},
                            {
                              text: '删除',
                              style: 'destructive',
                              onPress: () => {
                                void api
                                  .del(
                                    `/api/glossaries/${detail.id}/entries/${entry.id}`,
                                    true,
                                  )
                                  .then(() => {
                                    setDetail({
                                      ...detail,
                                      entries: detail.entries.filter(
                                        (x: any) => x.id !== entry.id,
                                      ),
                                    });
                                    void load();
                                  })
                                  .catch(e => {
                                    setError(e.message);
                                    toast(e.message);
                                  });
                              },
                            },
                          ])
                        }
                      />
                    </View>
                  </View>
                );
              })()
            ) : (
              <View style={{gap: 18}}>
                {kind === 'media' && (
                  <View style={s.card}>
                    <Text style={s.heading}>
                      {mediaState(detail.details?.state)} ·{' '}
                      {detail.details?.progress || 0}%
                    </Text>
                    <ErrorNotice message={detail.details?.message} />
                    <Button
                      title="刷新任务"
                      kind="secondary"
                      busy={detailBusy}
                      onPress={() => {
                        void open(detail);
                      }}
                    />
                  </View>
                )}
                <View style={s.card}>
                  <Text style={s.label}>原文</Text>
                  <Text selectable style={s.body}>
                    {detail.source_text || '尚无内容'}
                  </Text>
                </View>
                <View style={s.card}>
                  <Text style={s.label}>
                    {kind === 'records'
                      ? operations[detail.operation] || '译文'
                      : '译文'}
                  </Text>
                  <Text
                    selectable
                    style={[s.body, {fontSize: 18, lineHeight: 29}]}>
                    {resultText || '尚无内容'}
                  </Text>
                </View>
                {kind === 'phrases' && (
                  <Text style={s.muted}>{detail.note || '暂未添加备注'}</Text>
                )}
              </View>
            )
          }
          ListFooterComponent={
            <View style={{gap: 12}}>
              <ErrorNotice message={error} />
              {!!error && (
                <Button
                  title="重新加载内容"
                  kind="secondary"
                  busy={detailBusy}
                  onPress={() => {
                    if (sessionId && segmentCursor) void moreSegments();
                    else if (sessionId) setDetailRevision(value => value + 1);
                    else void open(detail);
                  }}
                />
              )}
              {segmentCursor && !error && (
                <Button
                  title="更多字幕"
                  kind="secondary"
                  busy={detailBusy}
                  onPress={() => {
                    void moreSegments();
                  }}
                />
              )}
              {segmentQuery && !detailBusy && !detailRows.length && (
                <Button
                  title="清除搜索"
                  kind="secondary"
                  onPress={() => setSegmentQuery('')}
                />
              )}
            </View>
          }
        />
      )}
      <Sheet
        title="记录操作"
        visible={actions && !!detail}
        close={() => setActions(false)}>
        {detail && (
          <>
            {kind === 'sessions' ? (
              <>
                <Text style={s.muted}>
                  {sessionStatus[detail.status] || detail.status} ·{' '}
                  {detail.segment_count} 句
                </Text>
                <Button
                  title="修改标题"
                  kind="secondary"
                  onPress={() => {
                    setValue(detail.title);
                    setActions(false);
                    setEdit('name');
                  }}
                />
                <View style={s.row}>
                  <Button
                    title="生成摘要"
                    kind="secondary"
                    onPress={() => seed('', 'summary', detail.session_id)}
                  />
                  <Button
                    title="提取术语"
                    kind="secondary"
                    onPress={() => seed('', 'terms', detail.session_id)}
                  />
                </View>
                <Choice
                  label="导出音轨"
                  value={exportSource}
                  items={Object.fromEntries(
                    (detail.tracks || []).map((track: any) => [
                      track.source,
                      track.source === 'mic' ? '麦克风' : '桌面系统音频',
                    ]),
                  )}
                  onChange={setExportSource}
                />
                <View style={s.row}>
                  {(['txt', 'srt'] as const).map(format => (
                    <Button
                      key={format}
                      title={'导出 ' + format.toUpperCase()}
                      kind="secondary"
                      onPress={() => {
                        void api
                          .text(
                            `/api/translation/sessions/${detail.session_id}/export?format=${format}&content=bilingual&source=${exportSource}`,
                          )
                          .then(content =>
                            native.exportFile(
                              detail.title + '.' + format,
                              content,
                            ),
                          )
                          .catch(e => {
                            setError(e.message);
                            toast(e.message);
                          });
                      }}
                    />
                  ))}
                </View>
              </>
            ) : kind === 'glossaries' ? (
              <>
                <Button title="添加术语" onPress={editTerm} />
                <Button
                  title="重命名"
                  kind="secondary"
                  onPress={() => editAction('name', detail.name)}
                />
              </>
            ) : (
              <>
                {kind === 'phrases' && (
                  <Button
                    title="编辑备注"
                    kind="secondary"
                    onPress={() => editAction('note', detail.note || '')}
                  />
                )}
                <Button
                  title="复制双语"
                  kind="secondary"
                  disabled={!detail.source_text && !resultText}
                  onPress={() => {
                    void native
                      .copy((detail.source_text || '') + '\n' + resultText)
                      .then(() => toast('已复制'))
                      .catch(e => toast(e.message));
                  }}
                />
                <Button
                  title="再次翻译原文"
                  kind="secondary"
                  disabled={!detail.source_text}
                  onPress={() => {
                    setActions(false);
                    seed(detail.source_text);
                  }}
                />
                <Button
                  title={
                    detail.details?.subtitle_format ? '导出字幕' : '导出文字'
                  }
                  kind="secondary"
                  disabled={!resultText}
                  onPress={() => {
                    void native
                      .exportFile(
                        detail.details?.subtitle_format
                          ? '译言字幕.' + detail.details.subtitle_format
                          : (detail.title || '译言收藏') + '.txt',
                        detail.details?.subtitle_format
                          ? resultText
                          : (detail.source_text || '') + '\n\n' + resultText,
                      )
                      .then(saved => {
                        if (saved) toast('文件已保存到所选位置');
                      })
                      .catch(e => toast(e.message));
                  }}
                />
                {kind === 'media' &&
                  !['done', 'error', 'cancelled'].includes(
                    detail.details?.state,
                  ) && (
                    <Button
                      title="取消处理"
                      kind="danger"
                      onPress={() =>
                        Alert.alert('停止文件处理？', '已完成的内容会保留。', [
                          {text: '取消', style: 'cancel'},
                          {
                            text: '停止处理',
                            style: 'destructive',
                            onPress: () => {
                              void api
                                .post(
                                  `/api/workspace/media/${detail.id}/cancel`,
                                  {},
                                  true,
                                )
                                .then(() => open(detail))
                                .catch(e => toast(e.message));
                            },
                          },
                        ])
                      }
                    />
                  )}
              </>
            )}
            <Button
              title={'删除' + tabs[kind]}
              kind="danger"
              onPress={() => remove(detail)}
            />
          </>
        )}
      </Sheet>
      <Sheet
        title={
          edit === 'entry'
            ? editingEntry
              ? '编辑术语'
              : '添加术语'
            : edit === 'note'
            ? '收藏备注'
            : edit === 'create'
            ? '新建术语本'
            : '修改名称'
        }
        visible={edit !== null}
        dismissDisabled={saving}
        close={() => {
          if (!saving) setEdit(null);
        }}>
        {edit === 'entry' && (
          <LanguagePair
            source={source}
            target={target}
            setSource={setSource}
            setTarget={setTarget}
          />
        )}
        <Field
          label={
            edit === 'entry' ? '原文术语' : edit === 'note' ? '备注' : '名称'
          }
          value={value}
          onChangeText={setValue}
          maxLength={edit === 'note' ? 2000 : edit === 'entry' ? 200 : 100}
          multiline={edit === 'note'}
        />
        {edit === 'entry' && (
          <Field
            label="指定译法"
            value={term}
            onChangeText={setTerm}
            maxLength={200}
          />
        )}
        <ErrorNotice message={error} />
        <Button
          title="保存"
          busy={saving}
          onPress={() => {
            void save();
          }}
        />
      </Sheet>
      <Sheet
        title="音视频翻译"
        visible={upload}
        dismissDisabled={saving}
        close={() => {
          if (!saving) setUpload(false);
        }}>
        <Text style={s.body}>
          导入已有文件进行识别和翻译，不采集系统音频。支持常见音视频格式，最大
          100 MB、20 分钟。
        </Text>
        <LanguagePair
          source={source}
          target={target}
          setSource={setSource}
          setTarget={setTarget}
          supported={['zh', 'en']}
          disabled={saving}
        />
        <Button
          title="选择文件并上传"
          busy={saving}
          onPress={() => {
            void submitMedia();
          }}
        />
        <ErrorNotice message={error} />
      </Sheet>
    </Page>
  );
}
function mediaState(state: string) {
  return (
    (
      {
        queued: '排队中',
        transcoding: '提取音轨',
        recognizing: '识别中',
        translating: '翻译中',
        done: '已完成',
        error: '处理失败',
        cancelled: '已取消',
      } as Record<string, string>
    )[state] || '处理中'
  );
}
