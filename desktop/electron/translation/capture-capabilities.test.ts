import { describe, expect, it } from 'vitest';
import { captureCapabilities } from './capture-capabilities.js';

describe('system capture capabilities', () => {
  it.each(['23.2.0', '23.6.0', '24.0.0', '25.6.0'])('uses native CoreAudio Tap on supported Darwin %s', release => {
    expect(captureCapabilities('darwin', release)).toEqual({ platform: 'darwin', system_picker_available: false, system_audio_available: true, system_audio_backend: 'core-audio-tap' });
  });
  it.each(['22.6.0', '23.0.0', '23.1.0', '', 'unknown', '24-invalid'])('does not advertise CoreAudio Tap on unsupported or unknown Darwin %s', release => {
    expect(captureCapabilities('darwin', release).system_audio_available).toBe(false);
  });
  it('keeps Windows WASAPI separate from the Mac display-media path', () => {
    expect(captureCapabilities('win32', '10.0.0')).toEqual({ platform: 'win32', system_picker_available: false, system_audio_available: true, system_audio_backend: 'wasapi' });
    expect(captureCapabilities('linux', '6.0.0').system_audio_backend).toBe('unavailable');
  });
});
