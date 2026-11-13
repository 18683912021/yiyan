import os from 'node:os';
import type { CaptureCapabilities } from './contracts.js';

/** Electron 43 uses CoreAudio Tap for macOS 14.2+ (Darwin 23.2+).
 * Its useSystemPicker implementation returns only video, so the application
 * explicitly grants loopback audio instead. Windows keeps native WASAPI.
 * Availability is a platform capability, not proof of an OS permission grant.
 */
export function captureCapabilities(platform = process.platform, kernelRelease = os.release()): CaptureCapabilities {
  const version = /^(\d+)\.(\d+)(?:\.|$)/.exec(kernelRelease);
  const major = version ? Number(version[1]) : NaN;
  const minor = version ? Number(version[2]) : NaN;
  const coreAudio = platform === 'darwin' && (major > 23 || (major === 23 && minor >= 2));
  const backend = coreAudio ? 'core-audio-tap' : platform === 'win32' ? 'wasapi' : 'unavailable';
  return { platform, system_picker_available: false, system_audio_available: backend !== 'unavailable', system_audio_backend: backend };
}
