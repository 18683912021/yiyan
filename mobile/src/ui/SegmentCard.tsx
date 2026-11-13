import React, {useEffect, useRef, useState} from 'react';
import {Text, View} from 'react-native';
import {api} from '../api/client';
import {native} from '../native/mobile';
import type {Segment} from '../translation/types';
import {Button, ErrorNotice, Field, Sheet, s, useToast} from './kit';
export function SegmentCard({
  segment,
  changed,
}: {
  segment: Segment;
  changed: (value: Segment) => void;
}) {
  const [edit, setEdit] = useState(false);
  const [source, setSource] = useState('');
  const [target, setTarget] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const controller = useRef<AbortController | null>(null);
  const toast = useToast();
  useEffect(() => () => controller.current?.abort(), []);
  async function retry() {
    setBusy(true);
    setError('');
    const request = new AbortController();
    controller.current = request;
    try {
      await api.post(
        `/api/translation/sessions/${segment.session_id}/segments/${segment.segment_id}/retry`,
        {},
        true,
        {signal: request.signal},
      );
      for (let attempt = 0; attempt < 20; attempt++) {
        await new Promise<void>(resolve => setTimeout(() => resolve(), 1000));
        if (request.signal.aborted) return;
        const page = await api.get<{items: Segment[]}>(
          `/api/translation/sessions/${
            segment.session_id
          }/segments?limit=100&q=${encodeURIComponent(
            segment.source_text.slice(0, 100),
          )}`,
          true,
          {signal: request.signal},
        );
        const result = page.items.find(
          item => item.segment_id === segment.segment_id,
        );
        if (result) {
          changed(result);
          if (result.translation_state === 'done') {
            toast('这句已重新翻译');
            return;
          }
          if (result.translation_state === 'error')
            throw new Error('重试未完成，请稍后再试');
        }
      }
      setError('服务器仍在处理，可稍后重新打开记录查看结果');
    } catch (e) {
      if (!request.signal.aborted) setError((e as Error).message);
    } finally {
      if (!request.signal.aborted) setBusy(false);
    }
  }
  return (
    <View style={s.card}>
      <Text style={s.muted}>
        {Math.floor(segment.start_ms / 60000)}:
        {String(Math.floor(segment.start_ms / 1000) % 60).padStart(2, '0')} ·{' '}
        {segment.source === 'mic' ? '麦克风' : '系统音频'}
      </Text>
      <Text selectable style={s.muted}>
        {segment.source_text}
      </Text>
      <Text selectable style={s.body}>
        {segment.translation_text || '这句尚无译文'}
      </Text>
      <ErrorNotice message={error} />
      <View style={[s.row, {flexWrap: 'wrap'}]}>
        <Button
          title="复制"
          kind="secondary"
          compact
          onPress={() => {
            void native
              .copy(segment.source_text + '\n' + segment.translation_text)
              .then(() => toast('已复制'));
          }}
        />
        <Button
          title="校对"
          kind="secondary"
          compact
          disabled={busy}
          onPress={() => {
            setSource(segment.source_text);
            setTarget(segment.translation_text);
            setError('');
            setEdit(true);
          }}
        />
        <Button
          title="收藏"
          kind="secondary"
          compact
          onPress={() => {
            void api
              .post(
                '/api/workspace/phrases',
                {
                  source_text: segment.source_text,
                  translation_text: segment.translation_text,
                  source_language: segment.source_language,
                  target_language: segment.target_language,
                  note: '',
                  session_id: segment.session_id,
                  segment_id: segment.segment_id,
                },
                true,
              )
              .then(() => toast('已收藏'))
              .catch(e => setError(e.message));
          }}
        />
        {segment.can_retry && (
          <Button
            title="重试翻译"
            kind="secondary"
            compact
            busy={busy}
            onPress={() => {
              void retry();
            }}
          />
        )}
      </View>
      <Sheet
        title="校对这句字幕"
        visible={edit}
        dismissDisabled={busy}
        close={() => {
          if (!busy) setEdit(false);
        }}>
        <Text style={s.muted}>
          校对会同步到桌面端，服务器保留修订记录。若其他设备已修改此句，请刷新后再编辑。
        </Text>
        <Field
          label="原文"
          value={source}
          onChangeText={setSource}
          multiline
          maxLength={12000}
        />
        <Field
          label="译文"
          value={target}
          onChangeText={setTarget}
          multiline
          maxLength={24000}
        />
        <ErrorNotice message={error} />
        <Button
          title="保存校对"
          busy={busy}
          disabled={!source.trim() || !target.trim()}
          onPress={() => {
            setBusy(true);
            void api
              .patch<Segment>(
                `/api/workspace/segments/${segment.segment_id}`,
                {
                  source_text: source,
                  translation_text: target,
                  source_revision: segment.source_revision,
                },
                true,
              )
              .then(value => {
                changed(value);
                setEdit(false);
                toast('已保存校对');
              })
              .catch(e => setError(e.message))
              .finally(() => setBusy(false));
          }}
        />
      </Sheet>
    </View>
  );
}
