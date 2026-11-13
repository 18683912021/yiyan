import type { Track } from './types';
/** Recognize capture failures without treating provider or persistence failures as device faults. */
export function isCaptureFailure(message: string | null | undefined): boolean {
  return !!message && /CAPTURE_|SYSTEM_AUDIO_|所选共享来源没有音频|音轨|麦克风|音频设备|采集窗口|采集已停止|共享来源|共享选择器|系统音频录制|NotAllowedError|NotFoundError|NotReadableError|Permission denied/i.test(message);
}
/** Keep IPC diagnostics in the snapshot while presenting an actionable device message. */
export function captureFailureDescription(message: string): string {
  return message.replace(/^Error invoking remote method ['"]translation:[^'"]+['"]:\s*(?:Error:\s*)?/, '').replace(/^(?:SYSTEM_AUDIO_|CAPTURE_)[A-Z_]+:\s*/, '');
}
/** Used only by an explicit UI action; preserve the user's chosen microphone language direction. */
export function microphoneOnly(tracks: Track[]): Track[] {
  const direction = tracks.find(track => track.source === 'mic') || tracks[0] || { source_language: 'zh', target_language: 'en' };
  return [{ source: 'mic', source_language: direction.source_language, target_language: direction.target_language }];
}
