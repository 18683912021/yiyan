import React, {useEffect, useRef, useState} from 'react';
import {Alert, Keyboard, Pressable, ScrollView, Text, View} from 'react-native';
import {api} from '../api/client';
import {native} from '../native/mobile';
import {operations} from '../translation/types';
import {useLayout} from './layout';
import {
  Button,
  Choice,
  ErrorNotice,
  Field,
  Header,
  LanguagePair,
  Page,
  Sheet,
  s,
  useToast,
} from './kit';
export interface TextSeed {
  text: string;
  source?: string;
  target?: string;
  operation?: string;
  session_id?: string;
  nonce: number;
  subtitle_format?: 'srt' | 'vtt';
}
export function TextTranslation({
  email,
  seed,
}: {
  email: string;
  seed?: TextSeed;
}) {
  const layout = useLayout();
  const [text, setText] = useState('');
  const [source, setSource] = useState('auto');
  const [target, setTarget] = useState('zh');
  const [operation, setOperation] = useState('translate');
  const [output, setOutput] = useState('');
  const [record, setRecord] = useState<any>(null);
  const [glossary, setGlossary] = useState('');
  const [glossaries, setGlossaries] = useState<Record<string, string>>({
    '': '不使用术语本',
  });
  const [sessionId, setSessionId] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [tools, setTools] = useState(false);
  const [loading, setLoading] = useState(false);
  const [subtitle, setSubtitle] = useState<'srt' | 'vtt'>();
  const abort = useRef<AbortController | null>(null);
  const scroll = useRef<ScrollView>(null);
  const resultOffset = useRef(0);
  const resultRevealed = useRef(false);
  const hydrated = useRef(false);
  const edited = useRef(false);
  const importGeneration = useRef(0);
  const toast = useToast();
  const seedRef = useRef(seed);
  seedRef.current = seed;
  const key = 'text_draft:' + email;
  useEffect(() => {
    if (!output || layout.keyboard || resultRevealed.current) return;
    const timer = setTimeout(() => {
      resultRevealed.current = true;
      scroll.current?.scrollTo({y: resultOffset.current, animated: true});
    }, 180);
    return () => clearTimeout(timer);
  }, [output, layout.keyboard]);
  useEffect(() => {
    let alive = true;
    const imports = importGeneration;
    void native
      .get(key)
      .then(raw => {
        if (alive && raw && !seedRef.current && !edited.current) {
          const draft = JSON.parse(raw);
          setText(draft.text || '');
          setSource(draft.source || 'auto');
          setTarget(draft.target || 'zh');
        }
        hydrated.current = true;
      })
      .catch(() => {
        hydrated.current = true;
      });
    return () => {
      alive = false;
      imports.current++;
      abort.current?.abort();
      abort.current = null;
    };
  }, [key]);
  useEffect(() => {
    if (seed) {
      abort.current?.abort();
      abort.current = null;
      importGeneration.current++;
      setLoading(false);
      setBusy(false);
      setText(seed.text);
      setSource(seed.source || 'auto');
      setTarget(seed.target || 'zh');
      setOperation(seed.operation || 'translate');
      setSessionId(seed.session_id);
      setSubtitle(seed.subtitle_format);
      setOutput('');
      setRecord(null);
      setError('');
    }
  }, [seed]);
  useEffect(() => {
    if (hydrated.current)
      void native
        .set(key, JSON.stringify({text, source, target}))
        .catch(() => {});
  }, [text, source, target, key]);
  useEffect(() => {
    if (tools)
      void api
        .get<any>('/api/glossaries', true)
        .then(data =>
          setGlossaries({
            '': '不使用术语本',
            ...Object.fromEntries(data.items.map((g: any) => [g.id, g.name])),
          }),
        )
        .catch(e => toast(e.message));
  }, [tools, toast]);
  async function run() {
    if (busy) return;
    if (!text.trim() && !sessionId) {
      setError('先输入一段文字');
      return;
    }
    if (operation === 'terms' && source === 'auto') {
      setError('提取术语前请选择原文语言');
      return;
    }
    Keyboard.dismiss();
    resultRevealed.current = false;
    setBusy(true);
    setError('');
    setOutput('');
    setRecord(null);
    const controller = new AbortController();
    abort.current = controller;
    try {
      await api.stream(
        '/api/workspace/run',
        {
          text,
          source_language: source,
          target_language: target,
          operation,
          glossary_id: glossary || null,
          ...(sessionId ? {session_id: sessionId} : {}),
          ...(subtitle ? {subtitle_format: subtitle} : {}),
        },
        event => {
          if (controller !== abort.current) return;
          if (event.type === 'delta') setOutput(value => value + event.text);
          if (event.type === 'done') {
            setRecord(event.record);
            setOutput(event.record.output_text);
            toast('已完成并保存到资料库');
          }
        },
        controller.signal,
      );
    } catch (e) {
      if (controller === abort.current) setError((e as Error).message);
    } finally {
      if (controller === abort.current) {
        setBusy(false);
        abort.current = null;
      }
    }
  }
  async function importFile(kind: 'image' | 'subtitle') {
    const generation = ++importGeneration.current;
    setTools(false);
    setError('');
    setLoading(true);
    let file;
    try {
      file = await native.pick(
        kind === 'image'
          ? ['image/png', 'image/jpeg']
          : ['text/*', 'application/x-subrip', 'application/octet-stream'],
      );
      if (!file || generation !== importGeneration.current) return;
      if (kind === 'image') {
        if (file.size > 4 * 1024 * 1024)
          throw new Error('图片需小于 4 MB，请裁剪后重试');
        const body = new FormData();
        body.append('file', {
          uri: file.uri,
          type: file.type,
          name: file.name,
        } as any);
        const data = await api.upload<any>('/api/workspace/ocr', body);
        if (generation !== importGeneration.current) return;
        setText(data.text);
        setSubtitle(undefined);
        toast('已识别图片文字，请核对后翻译');
      } else {
        const format = file.name.toLowerCase().endsWith('.srt')
          ? 'srt'
          : file.name.toLowerCase().endsWith('.vtt')
          ? 'vtt'
          : null;
        if (!format) throw new Error('请选择 UTF-8 编码的 .srt 或 .vtt 字幕');
        const value = await native.readText(file.uri);
        if (generation !== importGeneration.current) return;
        if (value.length > 16000)
          throw new Error('字幕超过 16,000 字符，请分段处理');
        setText(value);
        setSubtitle(format);
        toast('已导入字幕，翻译时会保留时间轴');
      }
      setSessionId(undefined);
      setOperation('translate');
      setOutput('');
      setRecord(null);
    } catch (e) {
      if (generation === importGeneration.current)
        setError((e as Error).message);
    } finally {
      if (file) await native.discard(file.uri).catch(() => {});
      if (generation === importGeneration.current) setLoading(false);
    }
  }
  const changeText = (value: string) => {
    edited.current = true;
    setText(value);
    setRecord(null);
    setOutput('');
    setSessionId(undefined);
  };
  return (
    <Page
      scrollRef={scroll}
      header={
        <View style={s.spread}>
          <Header title="文字翻译" subtitle="不止译得准确，也要说得自然" />
          <Button
            title="工具"
            compact
            kind="secondary"
            disabled={busy || loading}
            onPress={() => setTools(true)}
          />
        </View>
      }
      footer={
        busy ? (
          <Button
            title="停止生成"
            kind="secondary"
            onPress={() => abort.current?.abort()}
          />
        ) : (
          <Button
            title={loading ? '正在读取文件' : operations[operation]!}
            busy={loading}
            disabled={!text.trim() && !sessionId}
            onPress={() => {
              void run();
            }}
          />
        )
      }>
      <LanguagePair
        source={source}
        target={target}
        setSource={v => {
          setSource(v);
          setOutput('');
          setRecord(null);
        }}
        setTarget={v => {
          setTarget(v);
          setOutput('');
          setRecord(null);
        }}
        auto
        disabled={busy || loading}
      />
      <Choice
        label="处理方式"
        value={operation}
        items={operations}
        disabled={busy || loading || !!subtitle}
        onChange={key => {
          setOperation(key);
          setRecord(null);
          setOutput('');
          if (!['summary', 'terms'].includes(key)) setSessionId(undefined);
        }}
      />
      <View style={s.card}>
        <View style={s.spread}>
          <Text style={s.label}>
            {subtitle
              ? `${subtitle.toUpperCase()} 字幕 · 保留时间轴`
              : sessionId
              ? '来自翻译会话'
              : '原文'}
          </Text>
          <Pressable
            disabled={busy || loading || !text}
            accessibilityRole="button"
            accessibilityLabel="清空原文"
            accessibilityState={{disabled: busy || loading || !text}}
            onPress={() =>
              Alert.alert(
                '清空当前文字？',
                '原文和当前译文会被清空，已保存的记录仍在资料库。',
                [
                  {text: '取消', style: 'cancel'},
                  {
                    text: '清空',
                    style: 'destructive',
                    onPress: () => {
                      changeText('');
                      setSubtitle(undefined);
                      setSessionId(undefined);
                    },
                  },
                ],
              )
            }
            style={({pressed}) => ({
              paddingHorizontal: 12,
              minHeight: 44,
              justifyContent: 'center',
              opacity: busy || loading || !text ? 0.4 : pressed ? 0.6 : 1,
            })}>
            <Text style={s.muted}>清空</Text>
          </Pressable>
        </View>
        <Field
          placeholder="输入或粘贴需要翻译的文字…"
          value={text}
          onChangeText={changeText}
          multiline
          scrollEnabled
          maxLength={16000}
          editable={!busy && !loading}
          style={{
            borderWidth: 0,
            paddingHorizontal: 0,
            paddingVertical: 0,
            minHeight: layout.keyboard
              ? 100
              : Math.max(120, Math.min(220, layout.height * 0.24)),
            maxHeight: 260,
            lineHeight: 28,
            fontSize: 18,
          }}
        />
        <Text style={[s.muted, {textAlign: 'right'}]}>
          {text.length.toLocaleString()} / 16,000
        </Text>
      </View>
      <ErrorNotice message={error} />
      {(output || busy) && (
        <View
          style={s.card}
          onLayout={event => {
            resultOffset.current = event.nativeEvent.layout.y;
          }}>
          <View style={s.spread}>
            <Text style={s.label}>
              {busy ? '正在生成…' : record ? '已保存' : '未完成 · 仅供暂存'}
            </Text>
            <Button
              compact
              title="复制"
              kind="secondary"
              disabled={!output}
              onPress={() => {
                void native.copy(output).then(() => toast('已复制'));
              }}
            />
          </View>
          <Text selectable style={[s.body, {fontSize: 19, lineHeight: 31}]}>
            {output || '正在组织表达…'}
          </Text>
          {record && (
            <View style={{gap: 10}}>
              <Button
                title={subtitle ? '导出字幕文件' : '分享文字'}
                kind="secondary"
                onPress={() => {
                  void (subtitle ? native.exportFile : native.shareFile)(
                    '译言翻译.' + (subtitle || 'txt'),
                    output,
                  )
                    .then(result => {
                      if (subtitle && result) toast('字幕已保存到所选位置');
                    })
                    .catch(e => toast(e.message));
                }}
              />
              <Button
                title="收藏这段表达"
                kind="secondary"
                onPress={() => {
                  void api
                    .post(
                      '/api/workspace/phrases',
                      {
                        source_text: record.source_text,
                        translation_text: record.output_text,
                        source_language: record.source_language,
                        target_language: record.target_language,
                        note: '',
                      },
                      true,
                    )
                    .then(() => toast('已收藏'))
                    .catch(e => toast(e.message));
                }}
              />
              {record.details?.terms?.length > 0 && (
                <Button
                  title="加入选中的术语本"
                  kind="secondary"
                  disabled={!glossary}
                  onPress={() => {
                    void (async () => {
                      for (const term of record.details.terms)
                        await api.post(
                          `/api/glossaries/${glossary}/entries`,
                          {
                            ...term,
                            source_language: record.source_language,
                            target_language: record.target_language,
                          },
                          true,
                        );
                      toast('已加入术语本');
                    })().catch(e => toast(e.message));
                  }}
                />
              )}
            </View>
          )}
        </View>
      )}
      <Sheet title="随手工具" visible={tools} close={() => setTools(false)}>
        <Button
          title="从图片提取文字"
          kind="secondary"
          onPress={() => {
            void importFile('image');
          }}
        />
        <Text style={s.muted}>
          从系统文件选择器选择图片，无需读取整个相册。支持 PNG / JPEG，最大 4
          MB；需要服务端开通图片识别。
        </Text>
        <Button
          title="导入 SRT / VTT 字幕"
          kind="secondary"
          onPress={() => {
            void importFile('subtitle');
          }}
        />
        <Text style={s.muted}>保留时间轴翻译字幕，完成后可保存或分享。</Text>
        <Choice
          label="本次使用的术语本"
          value={glossary}
          items={glossaries}
          onChange={setGlossary}
        />
      </Sheet>
    </Page>
  );
}
