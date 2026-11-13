import { describe, expect, it, vi } from 'vitest';
import { startTranslationFlow, requireReady } from './preflight';
import type { TranslationPreflight } from '../../api/translation';
const ready: TranslationPreflight = { ready: true, asr: { configured: true, reachable: true, message: '已验证初始化' }, translation: { configured: true, reachable: true, message: '短句翻译通过' }, checked_at: new Date().toISOString() };
function steps() { return { preflight: vi.fn(async () => ready), create: vi.fn(async () => ({ id: 'session' })), start: vi.fn(async () => 'live'), cleanup: vi.fn(async () => {}) }; }
describe('service checks before recording permission', () => {
  it('never allocates a session or requests capture when real provider checks fail', async () => {
    const flow = steps(); flow.preflight.mockResolvedValue({ ...ready, ready: false, asr: { configured: true, reachable: false, message: '语音服务拒绝凭证' } });
    await expect(startTranslationFlow(flow)).rejects.toThrow('语音服务拒绝凭证'); expect(flow.create).not.toHaveBeenCalled(); expect(flow.start).not.toHaveBeenCalled();
    expect(() => requireReady({ ...ready, asr: { configured: false, reachable: false, message: '未配置' } })).toThrow('未配置');
  });
  it('does not treat timeouts as permission to proceed', async () => {
    const flow = steps(); flow.preflight.mockRejectedValue(new Error('连接超时')); await expect(startTranslationFlow(flow)).rejects.toThrow('连接超时'); expect(flow.create).not.toHaveBeenCalled(); expect(flow.start).not.toHaveBeenCalled();
  });
  it('does not begin service checks if logout cancels while local preferences are still loading', async () => {
    const flow = steps(); const abort = new AbortController(); abort.abort();
    await expect(startTranslationFlow(flow, abort.signal)).rejects.toMatchObject({ code: 'REQUEST_CANCELLED' });
    expect(flow.preflight).not.toHaveBeenCalled(); expect(flow.create).not.toHaveBeenCalled(); expect(flow.start).not.toHaveBeenCalled();
  });
  it('does not create or capture after logout cancels a pending readiness response', async () => {
    const flow = steps(); const abort = new AbortController();
    let finishPreflight!: (report: TranslationPreflight) => void;
    flow.preflight.mockImplementation(() => new Promise(resolve => { finishPreflight = resolve; }));
    const pending = startTranslationFlow(flow, abort.signal); const cancelled = expect(pending).rejects.toMatchObject({ code: 'REQUEST_CANCELLED' });
    abort.abort(); finishPreflight(ready); await cancelled;
    expect(flow.create).not.toHaveBeenCalled(); expect(flow.start).not.toHaveBeenCalled();
  });
  it('cleans a draft if cancelled during creation and never opens capture', async () => {
    const flow = steps(); const abort = new AbortController(); flow.create.mockImplementation(async () => { abort.abort(); return { id: 'session' }; });
    await expect(startTranslationFlow(flow, abort.signal)).rejects.toMatchObject({ code: 'REQUEST_CANCELLED' }); expect(flow.cleanup).toHaveBeenCalledWith({ id: 'session' }); expect(flow.start).not.toHaveBeenCalled();
  });
  it('preserves the original capture error if draft cleanup also fails', async () => {
    const flow = steps(); flow.start.mockRejectedValue(new Error('权限被拒绝')); flow.cleanup.mockRejectedValue(new Error('离线')); await expect(startTranslationFlow(flow)).rejects.toThrow('权限被拒绝');
  });
});
