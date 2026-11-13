import { describe, expect, it } from 'vitest';
import { captureFailureDescription, isCaptureFailure, microphoneOnly } from './capture-recovery';
import type { Track } from './types';
describe('capture recovery choices', () => {
  it('offers device recovery for a no-audio stream, but not provider/network/save failures', () => {
    expect(isCaptureFailure("Error invoking remote method 'translation:start': Error: 所选共享来源没有音频。请配置虚拟声卡，或选择支持音频的来源。")).toBe(true);
    expect(isCaptureFailure('SYSTEM_AUDIO_NO_TRACK: 系统音频没有可用音轨')).toBe(true);
    expect(isCaptureFailure('无法连接服务，请检查后端地址及网络')).toBe(false);
    expect(isCaptureFailure('翻译结果保存失败')).toBe(false);
    expect(isCaptureFailure('语音识别：供应商拒绝当前凭证')).toBe(false);
  });
  it('keeps the actionable device message without exposing transport wrappers to the UI', () => {
    expect(captureFailureDescription("Error invoking remote method 'translation:start': Error: SYSTEM_AUDIO_NO_TRACK: 请在系统设置中允许系统音频录制。")).toBe('请在系统设置中允许系统音频录制。');
  });
  it('the explicit microphone action keeps the microphone direction in dual mode without mutating configuration', () => {
    const tracks: Track[] = [{ source: 'system', source_language: 'en', target_language: 'zh' }, { source: 'mic', source_language: 'zh', target_language: 'en' }];
    const selected = microphoneOnly(tracks);
    expect(selected).toEqual([{ source: 'mic', source_language: 'zh', target_language: 'en' }]); expect(tracks).toHaveLength(2); expect(selected[0]).not.toBe(tracks[1]);
  });
  it('keeps the selected language direction when the user changes a single system source to microphone', () => {
    expect(microphoneOnly([{ source: 'system', source_language: 'en', target_language: 'zh' }])).toEqual([{ source: 'mic', source_language: 'en', target_language: 'zh' }]);
  });
});
