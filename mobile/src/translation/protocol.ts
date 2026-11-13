import type {Segment} from './types';
export function applySegmentEvent(
  segments: Segment[],
  message: Record<string, any>,
): Segment[] {
  const complete = message.segment as Segment | undefined;
  const id = complete?.segment_id ?? message.segment_id;
  if (typeof id !== 'string') return segments;
  const index = segments.findIndex(segment => segment.segment_id === id);
  const previous = index < 0 ? undefined : segments[index];
  let next: Segment;
  if (complete) {
    if (
      previous &&
      (complete.source_revision < previous.source_revision ||
        (complete.source_revision === previous.source_revision &&
          complete.translation_revision < previous.translation_revision))
    )
      return segments;
    next = {...complete};
  } else {
    if (
      !previous ||
      message.type !== 'translation.delta' ||
      previous.asr_state !== 'final' ||
      previous.translation_state !== 'streaming'
    )
      return segments;
    if (
      message.source_revision !== previous.source_revision ||
      message.translation_revision !== previous.translation_revision ||
      message.request_id !== previous.request_id ||
      typeof message.delta !== 'string'
    )
      return segments;
    next = {
      ...previous,
      translation_text: previous.translation_text + message.delta,
    };
  }
  const updated = [...segments];
  if (index < 0) updated.push(next);
  else updated[index] = next;
  updated.sort(
    (a, b) =>
      a.start_ms - b.start_ms ||
      a.source.localeCompare(b.source) ||
      a.segment_seq - b.segment_seq,
  );
  return updated.slice(-600);
}

export function decodePCM(value: string): Uint8Array {
  const alphabet =
    'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const result: number[] = [];
  let accumulator = 0;
  let bits = 0;
  for (const c of value) {
    if (c === '=') break;
    const v = alphabet.indexOf(c);
    if (v < 0) continue;
    accumulator = (accumulator << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      result.push((accumulator >>> bits) & 255);
    }
  }
  return new Uint8Array(result);
}
export function encodeMicFrame(
  id: string,
  seq: number,
  offsetUs: number,
  pcm: Uint8Array,
): ArrayBuffer {
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
  )
    throw new Error('会话 ID 无效');
  const bytes = new Uint8Array(44 + pcm.length);
  const view = new DataView(bytes.buffer);
  bytes.set([65, 67, 80, 49, 1, 1, 1, 0]);
  id.replace(/-/g, '')
    .match(/../g)!
    .forEach((part, i) => (bytes[i + 8] = parseInt(part, 16)));
  for (const [index, number] of [
    [24, seq],
    [32, offsetUs],
  ] as [number, number][]) {
    view.setUint32(index, Math.floor(number / 4294967296));
    view.setUint32(index + 4, number >>> 0);
  }
  view.setUint32(40, pcm.length);
  bytes.set(pcm, 44);
  return bytes.buffer;
}

export function encodeBase64(bytes: Uint8Array): string {
  const chars =
    'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let result = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const n =
      (bytes[i]! << 16) | ((bytes[i + 1] || 0) << 8) | (bytes[i + 2] || 0);
    result +=
      chars[(n >>> 18) & 63]! +
      chars[(n >>> 12) & 63]! +
      (i + 1 < bytes.length ? chars[(n >>> 6) & 63] : '=') +
      (i + 2 < bytes.length ? chars[n & 63] : '=');
  }
  return result;
}
