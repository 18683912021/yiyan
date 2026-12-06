const {Buffer} = require('buffer');
import {
  applySegmentEvent,
  decodePCM,
  encodeBase64,
  encodeMicFrame,
} from '../src/translation/protocol';
import {validateServer} from '../src/config';
import {type Segment, subtitleTranslation} from '../src/translation/types';
jest.mock('../src/native/mobile', () => ({native: {}}));
test('microphone PCM uses the backend ACP1 frame layout without UUID precision loss', () => {
  const frame = encodeMicFrame(
    'ffffffff-ffff-4fff-bfff-ffffffffffff',
    2 ** 32 + 2,
    2 ** 33 + 19,
    new Uint8Array([0, 128, 255, 127]),
  );
  const bytes = new Uint8Array(frame);
  const view = new DataView(frame);
  expect(Array.from(bytes.slice(0, 8))).toEqual([65, 67, 80, 49, 1, 1, 1, 0]);
  expect(Array.from(bytes.slice(8, 24))).toEqual([
    255, 255, 255, 255, 255, 255, 79, 255, 191, 255, 255, 255, 255, 255, 255,
    255,
  ]);
  expect(view.getUint32(24)).toBe(1);
  expect(view.getUint32(28)).toBe(2);
  expect(view.getUint32(32)).toBe(2);
  expect(view.getUint32(36)).toBe(19);
  expect(view.getUint32(40)).toBe(4);
  expect(Array.from(bytes.slice(44))).toEqual([0, 128, 255, 127]);
});
test('native bridge base64 round trips every byte and all padding lengths', () => {
  for (const length of [1, 2, 3, 255, 256, 1280]) {
    const bytes = Uint8Array.from({length}, (_, i) => i % 256);
    const encoded = encodeBase64(bytes);
    expect(encoded).toBe(Buffer.from(bytes).toString('base64'));
    expect(decodePCM(encoded)).toEqual(bytes);
  }
});
test('late translation revisions cannot replace newer text', () => {
  const segment: any = {
    segment_id: 'one',
    source_revision: 2,
    translation_revision: 3,
    asr_state: 'final',
    translation_state: 'streaming',
    request_id: 'latest',
    translation_text: 'new',
    start_ms: 0,
  };
  expect(
    applySegmentEvent([segment], {
      segment: {...segment, source_revision: 1, translation_text: 'stale'},
    }),
  ).toEqual([segment]);
  expect(
    applySegmentEvent([segment], {
      type: 'translation.delta',
      segment_id: 'one',
      source_revision: 2,
      translation_revision: 3,
      request_id: 'old',
      delta: 'bad',
    }),
  ).toEqual([segment]);
  expect(
    applySegmentEvent([segment], {
      type: 'translation.delta',
      segment_id: 'one',
      source_revision: 2,
      translation_revision: 3,
      request_id: 'latest',
      delta: ' text',
    })[0]?.translation_text,
  ).toBe('new text');
});
test('live lyrics hold the preview until the confirmed translation catches up', () => {
  const source: Segment = {
    session_id: 'session', segment_id: 'one', start_ms: 0, end_ms: null, segment_seq: 1,
    source: 'mic', source_text: 'Good morning', source_language: 'en', target_language: 'zh',
    asr_state: 'partial', translation_state: 'pending', request_id: null,
    source_revision: 1, translation_revision: 0, translation_text: '',
  };
  const [preview] = applySegmentEvent([source], {
    type: 'translation.preview', segment: {...source, preview_text: '早上好'},
  });
  expect(subtitleTranslation(preview!)).toBe('早上好');
  expect(subtitleTranslation({...preview!, asr_state: 'final', translation_state: 'streaming', translation_text: '早'})).toBe('早上好');
  expect(subtitleTranslation({...preview!, translation_state: 'done', translation_text: '早安'})).toBe('早安');
  expect(subtitleTranslation({...preview!, translation_state: 'error'})).toBe('');
});
test('server address keeps credentials off public cleartext connections', () => {
  expect(validateServer('http://10.0.2.2:8010/')).toBe('http://10.0.2.2:8010');
  expect(validateServer('https://yiyan.iyouzi.cc/api/')).toBe('https://yiyan.iyouzi.cc');
  expect(validateServer('https://translate.example.com')).toBe(
    'https://translate.example.com',
  );
  for (const value of [
    'http://example.com',
    'https://user:secret@example.com',
    'https://example.com?token=x',
    'https://example.com/path',
    'javascript:alert(1)',
    'http://127.0.0.1:99999',
  ])
    expect(() => validateServer(value)).toThrow();
});
