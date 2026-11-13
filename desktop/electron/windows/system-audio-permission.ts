import type { DisplayMediaRequestHandlerHandlerRequest, Streams, WebFrameMain } from 'electron';
import type { CaptureCapabilities } from '../translation/contracts.js';

/** Grant only the translation window's explicit system-audio request.
 * Electron 43's useSystemPicker path drops audio, while its explicit loopback
 * device routes to Chromium's CoreAudio Tap input on supported Macs.
 * getDisplayMedia requires video: use our own frame, never enumerate screens.
 * The capture host stops/removes this compatibility video track immediately.
 */
export function systemAudioStreams(
  request: DisplayMediaRequestHandlerHandlerRequest,
  trustedMainFrame: WebFrameMain | null,
  capabilities: CaptureCapabilities,
): Streams {
  if (!trustedMainFrame || request.frame !== trustedMainFrame || !request.audioRequested || !request.videoRequested) return {};
  if (!capabilities.system_audio_available || capabilities.system_audio_backend !== 'core-audio-tap') return {};
  return { video: trustedMainFrame, audio: 'loopback' };
}
