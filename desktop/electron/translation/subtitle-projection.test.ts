import { describe, expect, it } from 'vitest';
import { liveSubtitleSegments, subtitleContext, subtitleSegments, subtitleTranslation } from './subtitle-projection.js';
describe('subtitle selection', () => {
  it('retains the latest sentence of each track when one track produces several new sentences', () => {
    const segments = [{ source: 'mic', start_ms: 100 }, { source: 'system', start_ms: 200 }, { source: 'system', start_ms: 300 }, { source: 'system', start_ms: 400 }];
    expect(subtitleSegments(segments, true)).toEqual([segments[0], segments[3]]);
    expect(subtitleSegments(segments, false)).toEqual([segments[2], segments[3]]);
  });
  it('orders the two source projections by capture time even after a snapshot arrives out of order', () => {
    expect(subtitleSegments([{ source: 'system', start_ms: 800 }, { source: 'mic', start_ms: 300 }, { source: 'system', start_ms: 100 }], true)).toEqual([{ source: 'mic', start_ms: 300 }, { source: 'system', start_ms: 800 }]);
  });
});

it('shows current speech immediately and holds the previous target only in translation-only mode', () => {
  const finished = { source: 'system', start_ms: 0, translation_text: '完整译文', translation_state: 'done' };
  const pending = { source: 'system', start_ms: 100, translation_text: '', translation_state: 'pending' };
  const mic = { source: 'mic', start_ms: 50, translation_text: '另一音轨', translation_state: 'done' };
  expect(liveSubtitleSegments([finished, mic, pending], true, false)).toEqual([mic, pending]);
  expect(liveSubtitleSegments([finished, mic, pending], true, true)).toEqual([finished, mic]);
  const draft = { ...pending, preview_text: '新的译文' };
  expect(liveSubtitleSegments([finished, mic, draft], true, true)).toEqual([mic, draft]);
  expect(liveSubtitleSegments([finished, draft], false, true)).toEqual([finished, draft]);
  expect(subtitleTranslation({ ...draft, translation_text: '新', translation_state: 'streaming' })).toBe('新的译文');
  expect(subtitleTranslation({ ...draft, translation_text: '定稿', translation_state: 'done' })).toBe('定稿');
});

it('retains an idle track while bounding recent review context', () => {
  const idle = { segment_id: 'idle', source: 'mic', start_ms: 0, translation_state: 'done', translation_text: '译文' };
  const busy = Array.from({ length: 80 }, (_, i) => ({ ...idle, segment_id: String(i), source: 'system', start_ms: i + 1 }));
  const context = subtitleContext([idle, ...busy]);
  expect(context).toContain(idle); expect(context).toHaveLength(31); expect(context.at(-1)?.segment_id).toBe('79');
});
