import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, AUTHENTICATION_REQUIRED_EVENT } from './client';
import { getToken } from '../utils/token';
vi.mock('../config', () => ({ API_BASE: 'http://localhost:8010' }));
vi.mock('../utils/token', () => ({ getToken: vi.fn(async () => 'test-token') }));
const fetcher = vi.fn<typeof fetch>();
beforeEach(() => { vi.stubGlobal('fetch', fetcher); fetcher.mockReset(); vi.mocked(getToken).mockResolvedValue('test-token'); });
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });
function stalledFetch() { fetcher.mockImplementation(async (_url, init) => new Promise((_resolve, reject) => { init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true }); })); }
describe('HTTP boundary', () => {
  it('rejects a successful HTML fallback instead of treating it as empty JSON', async () => {
    fetcher.mockResolvedValue(new Response('<html>Vite fallback</html>', { status: 200, headers: { 'content-type': 'text/html' } }));
    await expect(api.get('/api/translation/preferences', true)).rejects.toMatchObject({ code: 'INVALID_RESPONSE', status: 200 });
  });
  it('keeps structured error codes and meaningful validation details', async () => {
    fetcher.mockResolvedValueOnce(new Response(JSON.stringify({ detail: { code: 'SMTP_NOT_CONFIGURED', message: '邮件服务尚未配置' } }), { status: 503 }));
    await expect(api.post('/send-code')).rejects.toMatchObject({ code: 'SMTP_NOT_CONFIGURED', message: '邮件服务尚未配置' });
    fetcher.mockResolvedValueOnce(new Response(JSON.stringify({ detail: [{ msg: '邮箱格式不正确' }, { msg: '密码长度不足' }] }), { status: 422 }));
    await expect(api.post('/register')).rejects.toMatchObject({ status: 422, message: '邮箱格式不正确；密码长度不足' });
  });
  it('signals expiry only for credentialed requests and leaves token decisions to the UI', async () => {
    const dispatchEvent = vi.fn(); vi.stubGlobal('window', { dispatchEvent });
    vi.stubGlobal('CustomEvent', class { constructor(public type: string, public options: unknown) {} });
    fetcher.mockImplementation(async () => new Response('{"detail":"无效凭证"}', { status: 401 }));
    await expect(api.post('/api/login', { password: 'wrong' })).rejects.toMatchObject({ status: 401 }); expect(dispatchEvent).not.toHaveBeenCalled();
    await expect(api.get('/api/translation/sessions?cursor=private', true)).rejects.toMatchObject({ status: 401 });
    expect(dispatchEvent).toHaveBeenCalledWith(expect.objectContaining({ type: AUTHENTICATION_REQUIRED_EVENT, options: { detail: { path: '/api/translation/sessions' } } }));
  });
  it('ignores an old account expiry signal after a different account has signed in', async () => {
    const dispatchEvent = vi.fn(); vi.stubGlobal('window', { dispatchEvent });
    vi.stubGlobal('CustomEvent', class { constructor(public type: string, public options: unknown) {} });
    let respond!: (response: Response) => void;
    fetcher.mockImplementation(() => new Promise(resolve => { respond = resolve; }));
    const request = api.get('/api/translation/sessions', true);
    const rejected = expect(request).rejects.toMatchObject({ status: 401 });
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
    vi.mocked(getToken).mockResolvedValue('new-account-token');
    respond(new Response('{"detail":"旧凭证已失效"}', { status: 401 }));
    await rejected; expect(dispatchEvent).not.toHaveBeenCalled();
  });
  it('distinguishes timeout, caller cancellation, and connection failure', async () => {
    vi.useFakeTimers(); stalledFetch();
    const timed = api.get('/slow', true, { timeoutMs: 50 }); const expectation = expect(timed).rejects.toMatchObject({ code: 'REQUEST_TIMEOUT' }); await vi.advanceTimersByTimeAsync(51); await expectation;
    const controller = new AbortController(); const cancelled = api.get('/cancel', true, { signal: controller.signal }); const cancellation = expect(cancelled).rejects.toMatchObject({ code: 'REQUEST_CANCELLED' }); await Promise.resolve(); controller.abort(); await cancellation;
    fetcher.mockRejectedValue(new TypeError('fetch failed')); await expect(api.get('/offline')).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
  });
  it('does not send an already cancelled request and accepts empty 204 deletes', async () => {
    const controller = new AbortController(); controller.abort(); await expect(api.get('/cancel', true, { signal: controller.signal })).rejects.toMatchObject({ code: 'REQUEST_CANCELLED' }); expect(fetcher).not.toHaveBeenCalled();
    fetcher.mockResolvedValue(new Response(null, { status: 204 })); await expect(api.del('/record', true)).resolves.toBeUndefined();
  });
  it('keeps downloads bounded, parses error JSON, and rejects a successful HTML/JSON fallback', async () => {
    fetcher.mockResolvedValueOnce(new Response('{"detail":{"code":"SRT_UNAVAILABLE","message":"时间轴尚未验证"}}', { status: 409 })); await expect(api.bytes('/export')).rejects.toMatchObject({ code: 'SRT_UNAVAILABLE', message: '时间轴尚未验证' });
    fetcher.mockResolvedValueOnce(new Response('<html/>', { headers: { 'content-type': 'text/html' } })); await expect(api.bytes('/export')).rejects.toMatchObject({ code: 'INVALID_DOWNLOAD' });
    fetcher.mockResolvedValueOnce(new Response('原文\n译文', { headers: { 'content-type': 'text/plain; charset=utf-8' } })); expect(new TextDecoder().decode(await api.bytes('/export'))).toBe('原文\n译文');
    vi.useFakeTimers(); stalledFetch(); const pending = expect(api.bytes('/export', true, { timeoutMs: 50 })).rejects.toMatchObject({ code: 'REQUEST_TIMEOUT' }); await vi.advanceTimersByTimeAsync(51); await pending;
  });
});

describe('stream integrity', () => {
  const response = (data: string) => new Response(data, { headers: { 'content-type': 'text/event-stream' } });
  it('accepts Windows line endings and keeps Unicode text', async () => {
    fetcher.mockResolvedValue(response('data: {"type":"delta","text":"你好"}\r\n\r\ndata: {"type":"done"}\r\n\r\n'));
    const onEvent = vi.fn(); await api.stream('/run', {}, onEvent, new AbortController().signal);
    expect(onEvent.mock.calls.map(call => call[0])).toEqual([{ type: 'delta', text: '你好' }, { type: 'done' }]);
  });
  it('does not misreport corrupt stream packets as a network outage', async () => {
    fetcher.mockResolvedValue(response('data: {broken}\n\n'));
    await expect(api.stream('/run', {}, vi.fn(), new AbortController().signal)).rejects.toMatchObject({ code: 'INVALID_STREAM' });
  });
  it('requires a completion event even after receiving useful partial output', async () => {
    fetcher.mockResolvedValue(response('data: {"type":"delta","text":"partial"}\n\n'));
    await expect(api.stream('/run', {}, vi.fn(), new AbortController().signal)).rejects.toMatchObject({ code: 'TRANSLATION_INCOMPLETE' });
  });
});
