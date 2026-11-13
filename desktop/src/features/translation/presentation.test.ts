import { describe, expect, it } from 'vitest';
import { canRetrySegment, segmentErrorLabel } from './presentation';
describe('retry eligibility respects server and ASR finality', () => {
  it('never offers translation retry for an interrupted ASR draft', () => {
    expect(canRetrySegment({ asr_state: 'interrupted', translation_state: 'error', can_retry: true })).toBe(false);
    expect(canRetrySegment({ asr_state: 'partial', translation_state: 'error', can_retry: true })).toBe(false);
  });
  it('requires an explicit retry permission on a failed final segment', () => {
    expect(canRetrySegment({ asr_state: 'final', translation_state: 'error' })).toBe(false);
    expect(canRetrySegment({ asr_state: 'final', translation_state: 'error', can_retry: false })).toBe(false);
    expect(canRetrySegment({ asr_state: 'final', translation_state: 'error', can_retry: true })).toBe(true);
    expect(canRetrySegment({ asr_state: 'final', translation_state: 'done', can_retry: true })).toBe(false);
  });
  it('shows a comprehensible error instead of raw provider codes', () => {
    expect(segmentErrorLabel('TRANSLATION_TIMEOUT')).toBe('翻译请求超时');
    expect(segmentErrorLabel('ASR_INCOMPLETE')).toContain('无法重试');
    expect(segmentErrorLabel('NEW_PROVIDER_ERROR')).not.toContain('NEW_PROVIDER_ERROR');
  });
});
