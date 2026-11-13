import { describe, expect, it } from 'vitest';
import { subtitleSegments } from './subtitle-projection.js';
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

import { stableSubtitleSegments } from './subtitle-projection.js';
it('keeps each complete bilingual sentence while the next track draft is pending', () => {
  const finished = { source: 'system', start_ms: 0, translation_text: '完整译文', translation_state: 'done' };
  const pending = { source: 'system', start_ms: 100, translation_text: '', translation_state: 'pending' };
  const mic = { source: 'mic', start_ms: 50, translation_text: '另一音轨', translation_state: 'done' };
  expect(stableSubtitleSegments([finished, mic, pending], true)).toEqual([finished, mic]);
});

import { subtitleContext } from './subtitle-projection';
it('retains an idle track while bounding recent review context', () => {
  const idle = { segment_id: 'idle', source: 'mic', start_ms: 0, translation_state: 'done' };
  const busy = Array.from({ length: 80 }, (_, i) => ({ segment_id: String(i), source: 'system', start_ms: i + 1, translation_state: 'done' }));
  const context = subtitleContext([idle, ...busy]);
  expect(context).toContain(idle); expect(context).toHaveLength(31); expect(context.at(-1)?.segment_id).toBe('79');
});
