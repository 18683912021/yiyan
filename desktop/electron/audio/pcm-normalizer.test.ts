import { describe, expect, it } from 'vitest';
import { normalizePcm, normalizePcmFast } from './pcm-normalizer.js';

describe('system audio channel conversion', () => {
  it.each([normalizePcm, normalizePcmFast])('preserves dialogue carried only by a surround center channel', convert => {
    const input = Buffer.alloc(12); // one six-channel PCM16 frame
    input.writeInt16LE(12000, 4); // center channel; left/right are silent
    expect(convert(input, 16000, 6).readInt16LE(0)).toBe(2000);
  });
  it('keeps ordinary stereo downmix unchanged', () => {
    const input = Buffer.alloc(4); input.writeInt16LE(4000, 0); input.writeInt16LE(8000, 2);
    expect(normalizePcm(input, 16000, 2).readInt16LE(0)).toBe(6000);
  });
});
