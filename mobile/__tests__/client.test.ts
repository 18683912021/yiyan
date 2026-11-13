jest.mock('../src/native/mobile', () => ({
  native: {get: jest.fn(async () => 'test-token')},
}));
import {api, onExpired} from '../src/api/client';
class FakeXHR {
  static last: FakeXHR;
  status = 200;
  readyState = 3;
  responseText = '';
  timeout = 0;
  onprogress = () => {};
  onreadystatechange = () => {};
  onload = () => {};
  onerror = () => {};
  ontimeout = () => {};
  onabort = () => {};
  constructor() {
    FakeXHR.last = this;
  }
  open() {}
  setRequestHeader() {}
  send() {}
  abort() {
    this.onabort();
  }
  push(value: string) {
    this.responseText += value;
    this.onprogress();
  }
}
beforeEach(() => {
  globalThis.XMLHttpRequest = FakeXHR as any;
});
test('split SSE events stream incrementally and require persisted done event', async () => {
  const received: any[] = [];
  const promise = api.stream(
    '/run',
    {},
    event => received.push(event),
    new AbortController().signal,
  );
  await Promise.resolve();
  await Promise.resolve();
  const xhr = FakeXHR.last;
  xhr.push('data: {"type":"delta","text":"你');
  expect(received).toHaveLength(0);
  xhr.push('好"}\n\ndata: {"type":"done","record":{"output_text":"你好"}}\n\n');
  xhr.onload();
  await promise;
  expect(received.map(e => e.type)).toEqual(['delta', 'done']);
});
test('an interrupted stream never reports a successful save', async () => {
  const promise = api.stream(
    '/run',
    {},
    () => {},
    new AbortController().signal,
  );
  const rejection = expect(promise).rejects.toThrow('部分结果尚未保存');
  await Promise.resolve();
  await Promise.resolve();
  FakeXHR.last.push('data: {"type":"delta","text":"partial"}\n\n');
  FakeXHR.last.onload();
  await rejection;
});
test('cancel detaches the request and rejects without claiming completion', async () => {
  const controller = new AbortController();
  const promise = api.stream('/run', {}, () => {}, controller.signal);
  const rejection = expect(promise).rejects.toThrow('已停止');
  await Promise.resolve();
  await Promise.resolve();
  controller.abort();
  await rejection;
});
test('authenticated 401 clears the app session through the expiry handler', async () => {
  const expired = jest.fn();
  onExpired(expired);
  globalThis.fetch = jest.fn(async () => ({
    ok: false,
    status: 401,
    text: async () => '{"detail":"expired"}',
  })) as any;
  await expect(api.get('/profile', true)).rejects.toThrow('expired');
  expect(expired).toHaveBeenCalledTimes(1);
  onExpired();
});
