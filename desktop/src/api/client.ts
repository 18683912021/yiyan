/** Shared HTTP boundary: bounded requests, explicit response contracts and non-destructive auth expiry. */
import { API_BASE } from '../config';
import { getToken } from '../utils/token';
export const AUTHENTICATION_REQUIRED_EVENT = 'api:authentication-required';
const DEFAULT_TIMEOUT_MS = 15_000;
export interface RequestOptions { timeoutMs?: number; signal?: AbortSignal; }
export class ApiError extends Error {
  constructor(public status: number, public detail: string, public code = 'HTTP_ERROR') { super(detail); this.name = 'ApiError'; }
}
function object(value: unknown): Record<string, unknown> | null { return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null; }
export function responseError(status: number, payload: unknown): ApiError {
  const root = object(payload); const detail = root?.detail; const structured = object(detail) || object(root?.error);
  let message: string | undefined;
  if (typeof detail === 'string') message = detail;
  else if (Array.isArray(detail)) message = detail.map(item => { const error = object(item); return typeof error?.msg === 'string' ? error.msg : '参数格式不正确'; }).join('；');
  else if (typeof structured?.message === 'string') message = structured.message;
  else if (typeof root?.message === 'string') message = root.message;
  const code = typeof structured?.code === 'string' ? structured.code : typeof root?.code === 'string' ? root.code : status === 401 ? 'AUTHENTICATION_REQUIRED' : 'HTTP_ERROR';
  return new ApiError(status, message || (status === 401 ? '登录已过期，请重新登录' : `请求失败（HTTP ${status}）`), code);
}
async function perform<T>(method: string, path: string, body: BodyInit | undefined, jsonBody: boolean, withAuth: boolean, options: RequestOptions, read: (response: Response) => Promise<T>): Promise<T> {
  const controller = new AbortController(); let timedOut = false;
  const callerAbort = () => controller.abort();
  options.signal?.addEventListener('abort', callerAbort, { once: true });
  if (options.signal?.aborted) controller.abort();
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  try {
    const headers: Record<string, string> = {};
    if (jsonBody) headers['Content-Type'] = 'application/json';
    const token = withAuth ? await getToken() : null;
    if (token) headers.Authorization = `Bearer ${token}`;
    if (controller.signal.aborted) throw new DOMException('Aborted', 'AbortError');
    const response = await fetch(`${API_BASE}${path}`, { method, body, headers, signal: controller.signal });
    if (!response.ok) {
      const payload = await response.json().catch(() => null);
      if (controller.signal.aborted) throw new DOMException('Aborted', 'AbortError');
      // A response sent under a previous account must not expire the newly logged-in account.
      if (response.status === 401 && withAuth && token && typeof window !== 'undefined' && await getToken() === token) window.dispatchEvent(new CustomEvent(AUTHENTICATION_REQUIRED_EVENT, { detail: { path: path.split('?')[0] } }));
      throw responseError(response.status, payload);
    }
    return await read(response);
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (options.signal?.aborted) throw new ApiError(0, '请求已取消', 'REQUEST_CANCELLED');
    if (timedOut) throw new ApiError(0, '请求超时，请重试或检查服务连接', 'REQUEST_TIMEOUT');
    if (error instanceof Error && error.name === 'AbortError') throw new ApiError(0, '请求已取消', 'REQUEST_CANCELLED');
    throw new ApiError(0, '无法连接服务，请检查后端地址及网络', 'NETWORK_ERROR');
  } finally { clearTimeout(timer); options.signal?.removeEventListener('abort', callerAbort); }
}
async function readJson<T>(response: Response): Promise<T> {
  if (response.status === 204) return undefined as T;
  try { return await response.json() as T; }
  catch (error) { if (!(error instanceof SyntaxError)) throw error; throw new ApiError(response.status, '服务返回了无效数据，请检查后端地址或服务状态', 'INVALID_RESPONSE'); }
}
function request<T>(method: string, path: string, body: Record<string, unknown> | undefined, withAuth: boolean, options: RequestOptions = {}) {
  return perform<T>(method, path, body === undefined ? undefined : JSON.stringify(body), body !== undefined, withAuth, options, readJson<T>);
}
export const api = {
  stream: (path: string, body: Record<string, unknown>, onEvent: (event: Record<string, unknown>) => void, signal: AbortSignal) =>
    perform<void>('POST', path, JSON.stringify(body), true, true, { signal, timeoutMs: body.subtitle_format ? 610_000 : 190_000 }, async response => {
      if (!response.headers.get('content-type')?.includes('text/event-stream') || !response.body) throw new ApiError(200, '服务未返回有效的翻译数据', 'INVALID_RESPONSE');
      const reader = response.body.getReader(); const decoder = new TextDecoder(); let buffer = ''; let finished = false;
      try {
        while (true) {
          const { value, done } = await reader.read(); buffer += decoder.decode(value, { stream: !done });
          if (buffer.length > 2_000_000) throw new ApiError(200, '翻译数据过大，请缩短文本后重试', 'INVALID_STREAM');
          let boundary: RegExpExecArray | null;
          while ((boundary = /\r?\n\r?\n/.exec(buffer))) {
            const packet = buffer.slice(0, boundary.index); buffer = buffer.slice(boundary.index + boundary[0].length);
            const data = packet.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trim()).join('\n');
            if (!data) continue;
            let event: Record<string, unknown>;
            try { const parsed = object(JSON.parse(data)); if (!parsed || typeof parsed.type !== 'string') throw new Error(); event = parsed; }
            catch { throw new ApiError(200, '翻译数据格式异常，请重试', 'INVALID_STREAM'); }
            if (event.type === 'error') throw new ApiError(200, String(event.message), String(event.code));
            if (event.type === 'done') finished = true;
            onEvent(event);
          }
          if (done) break;
        }
        if (!finished) throw new ApiError(200, '连接提前结束，当前结果尚未完整保存', 'TRANSLATION_INCOMPLETE');
      } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
    }),
  get: <T = any>(path: string, withAuth = false, options: RequestOptions = {}) => request<T>('GET', path, undefined, withAuth, options),
  post: <T = any>(path: string, body?: Record<string, unknown>, withAuth = false, options: RequestOptions = {}) => request<T>('POST', path, body, withAuth, options),
  put: <T = any>(path: string, body?: Record<string, unknown>, withAuth = false, options: RequestOptions = {}) => request<T>('PUT', path, body, withAuth, options),
  patch: <T = any>(path: string, body?: Record<string, unknown>, withAuth = false, options: RequestOptions = {}) => request<T>('PATCH', path, body, withAuth, options),
  del: <T = any>(path: string, withAuth = false, options: RequestOptions = {}) => request<T>('DELETE', path, undefined, withAuth, options),
  upload: <T = any>(path: string, body: FormData, options: RequestOptions = {}) => perform<T>('POST', path, body, false, true, { timeoutMs: 30_000, ...options }, readJson<T>),
  bytes: (path: string, withAuth = true, options: RequestOptions = {}) => perform<Uint8Array>('GET', path, undefined, false, withAuth, options, async response => {
    const type = response.headers.get('content-type') || '';
    if (/text\/html|application\/json/i.test(type)) throw new ApiError(response.status, '服务没有返回可下载的文件，请稍后重试', 'INVALID_DOWNLOAD');
    return new Uint8Array(await response.arrayBuffer());
  }),
};
