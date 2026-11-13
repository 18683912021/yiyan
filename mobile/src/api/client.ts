import {API_BASE} from '../config';
import {native} from '../native/mobile';
export class ApiError extends Error {
  constructor(public status: number, public detail: string) {
    super(detail);
  }
}
export interface RequestOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}
let expired: (() => void) | undefined;
export function onExpired(fn?: () => void) {
  expired = fn;
}
export function errorText(value: any, status: number) {
  const detail = value?.detail ?? value?.message;
  return typeof detail === 'string'
    ? detail
    : Array.isArray(detail)
    ? detail.map(x => x.msg).join('；')
    : typeof detail?.message === 'string'
    ? detail.message
    : `请求失败（${status}）`;
}
async function headers(auth: boolean): Promise<Record<string, string>> {
  const token = auth ? await native.get('auth_token') : null;
  return token ? {Authorization: `Bearer ${token}`} : {};
}
async function request<T>(
  method: string,
  path: string,
  body: unknown,
  auth: boolean,
  options: RequestOptions = {},
  text = false,
): Promise<T> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  options.signal?.addEventListener('abort', abort);
  const timer = setTimeout(abort, options.timeoutMs ?? 20000);
  try {
    if (options.signal?.aborted) controller.abort();
    const multipart = body instanceof FormData;
    const response = await fetch(API_BASE + path, {
      method,
      signal: controller.signal,
      headers: {
        ...(await headers(auth)),
        ...(body && !multipart ? {'Content-Type': 'application/json'} : {}),
      },
      body: body
        ? multipart
          ? (body as FormData)
          : JSON.stringify(body)
        : undefined,
    });
    if (response.status === 401 && auth) expired?.();
    const raw = await response.text();
    if (text && response.ok) return raw as T;
    let data;
    try {
      data = JSON.parse(raw);
    } catch {
      throw new ApiError(
        response.status,
        '服务返回了无法识别的内容，请检查服务地址',
      );
    }
    if (!response.ok)
      throw new ApiError(response.status, errorText(data, response.status));
    return data as T;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(
      0,
      controller.signal.aborted
        ? '请求已取消或超时，请重试'
        : '无法连接服务，请检查网络和服务地址',
    );
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', abort);
  }
}
/** RN fetch has no reliable incremental body reader. XHR responseText exposes SSE chunks. */
export async function stream(
  path: string,
  body: object,
  onEvent: (event: any) => void,
  signal: AbortSignal,
) {
  const authHeaders = await headers(true);
  if (signal.aborted) throw new Error('已停止');
  return new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    let consumed = 0;
    let pending = '';
    let done = false;
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', abort);
      if (error) reject(error);
      else resolve();
    };
    const abort = () => {
      xhr.abort();
      finish(new Error('已停止，部分结果尚未保存'));
    };
    const parse = () => {
      if (xhr.status !== 200 || settled) return;
      pending += xhr.responseText.slice(consumed);
      consumed = xhr.responseText.length;
      pending = pending.replace(/\r\n/g, '\n');
      let index;
      while ((index = pending.indexOf('\n\n')) >= 0) {
        const block = pending.slice(0, index);
        pending = pending.slice(index + 2);
        const data = block
          .split('\n')
          .filter(x => x.startsWith('data:'))
          .map(x => x.slice(5).trimStart())
          .join('\n');
        if (!data) continue;
        try {
          const event = JSON.parse(data);
          if (event.type === 'error') {
            finish(new Error(event.message || '处理未完成'));
            xhr.abort();
            return;
          }
          if (event.type === 'done') done = true;
          onEvent(event);
        } catch (error) {
          finish(
            error instanceof Error ? error : new Error('无法读取翻译结果'),
          );
          xhr.abort();
          return;
        }
      }
    };
    xhr.open('POST', API_BASE + path);
    xhr.setRequestHeader('Content-Type', 'application/json');
    Object.entries(authHeaders).forEach(([key, value]) =>
      xhr.setRequestHeader(key, value),
    );
    xhr.timeout = 610000;
    xhr.onprogress = parse;
    xhr.onreadystatechange = () => {
      if (xhr.readyState === 3) parse();
    };
    xhr.onload = () => {
      parse();
      if (xhr.status === 401) expired?.();
      if (xhr.status !== 200) {
        let data;
        try {
          data = JSON.parse(xhr.responseText);
        } catch {}
        finish(new ApiError(xhr.status, errorText(data, xhr.status)));
      } else
        finish(
          done ? undefined : new Error('连接已中断，部分结果尚未保存，请重试'),
        );
    };
    xhr.onerror = () => finish(new Error('网络中断，请重试'));
    xhr.ontimeout = () => finish(new Error('处理超时，请重试'));
    xhr.onabort = () => finish(new Error('已停止，部分结果尚未保存'));
    signal.addEventListener('abort', abort);
    xhr.send(JSON.stringify(body));
  });
}
export const api = {
  get: <T = any>(path: string, auth = false, options?: RequestOptions) =>
    request<T>('GET', path, undefined, auth, options),
  post: <T = any>(
    path: string,
    body?: Record<string, unknown>,
    auth = false,
    options?: RequestOptions,
  ) => request<T>('POST', path, body, auth, options),
  put: <T = any>(
    path: string,
    body?: Record<string, unknown>,
    auth = false,
    options?: RequestOptions,
  ) => request<T>('PUT', path, body, auth, options),
  patch: <T = any>(
    path: string,
    body?: Record<string, unknown>,
    auth = false,
    options?: RequestOptions,
  ) => request<T>('PATCH', path, body, auth, options),
  del: <T = any>(path: string, auth = false) =>
    request<T>('DELETE', path, undefined, auth),
  upload: <T = any>(path: string, body: FormData) =>
    request<T>('POST', path, body, true, {timeoutMs: 120000}),
  text: (path: string) =>
    request<string>('GET', path, undefined, true, {}, true),
  stream,
};
