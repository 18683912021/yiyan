import {PermissionsAndroid, Platform} from 'react-native';
jest.mock('../src/api/client', () => ({
  api: {post: jest.fn(), del: jest.fn(async () => {})},
}));
jest.mock('../src/native/mobile', () => ({
  native: {
    get: jest.fn(async () => 'test-token'),
    startMic: jest.fn(async () => {}),
    stopMic: jest.fn(async () => {}),
    on: jest.fn(() => ({remove() {}})),
  },
}));
jest.mock('../src/translation/socket', () => ({
  NativeSocket: class {
    static last: any;
    readyState = 1;
    onopen: any;
    onmessage: any;
    onclose: any;
    onerror: any;
    sent: any[] = [];
    constructor() {
      (this.constructor as any).last = this;
    }
    send(raw: any) {
      const data = typeof raw === 'string' ? JSON.parse(raw) : raw;
      this.sent.push(data);
      if (
        ['session.pause', 'session.stop', 'session.resume'].includes(data.type)
      )
        Promise.resolve().then(() =>
          this.event({
            type:
              data.type === 'session.pause'
                ? 'session.paused'
                : data.type === 'session.stop'
                ? 'session.completed'
                : 'session.resumed',
            command_id: data.command_id,
          }),
        );
    }
    event(data: any) {
      this.onmessage?.({data: JSON.stringify(data)});
    }
    close() {
      this.readyState = 3;
    }
  },
}));
import {native} from '../src/native/mobile';
import {api} from '../src/api/client';
import {NativeSocket} from '../src/translation/socket';
import {live} from '../src/translation/live';
const flush = async () => {
  for (let i = 0; i < 15; i++) await Promise.resolve();
};
const session = {
  session_id: 'ffffffff-ffff-4fff-bfff-ffffffffffff',
  status: 'preparing',
  tracks: [{source: 'mic', source_language: 'zh', target_language: 'en'}],
};
beforeEach(() => {
  jest.clearAllMocks();
  jest.replaceProperty(Platform, 'OS', 'android');
  jest
    .spyOn(PermissionsAndroid, 'request')
    .mockResolvedValue(PermissionsAndroid.RESULTS.GRANTED);
  (api.post as jest.Mock).mockImplementation(async (path: string) =>
    path.includes('preflight') ? {ready: true} : session,
  );
});
afterEach(async () => {
  await live.dispose();
  jest.restoreAllMocks();
});
async function started() {
  const pending = live.start('zh', 'en');
  await flush();
  const socket = (NativeSocket as any).last;
  socket.onopen();
  socket.event({type: 'ready'});
  await flush();
  socket.event({type: 'session.started'});
  await pending;
  return socket;
}
test('recording starts only after authenticated server readiness, using exactly one mic track', async () => {
  const pending = live.start('zh', 'en');
  await flush();
  const socket = (NativeSocket as any).last;
  expect(native.startMic).not.toHaveBeenCalled();
  socket.onopen();
  socket.event({type: 'ready'});
  await flush();
  expect(native.startMic).not.toHaveBeenCalled();
  socket.event({type: 'session.started'});
  await pending;
  expect(native.startMic).toHaveBeenCalledTimes(1);
  expect((api.post as jest.Mock).mock.calls[1][1].tracks).toEqual([
    {source: 'mic', source_language: 'zh', target_language: 'en'},
  ]);
  await live.pause();
  expect(live.state.status).toBe('paused');
  expect(native.stopMic).toHaveBeenCalled();
  await live.resume();
  expect(live.state.status).toBe('live');
  await live.stop();
  expect(live.state.status).toBe('completed');
});
test('native background interruption stops microphone and never auto-resumes it', async () => {
  await started();
  const callback = (native.on as jest.Mock).mock.calls.find(
    call => call[0] === 'MicInterrupted',
  )[1];
  callback({message: '已离开译言'});
  await flush();
  expect(live.state.status).toBe('paused');
  expect(live.state.error).toBe('已离开译言');
  expect(native.startMic).toHaveBeenCalledTimes(1);
});
test('logout cancels a pending startup before it can create a session or restart mic', async () => {
  let resolve!: (value: any) => void;
  (api.post as jest.Mock).mockImplementation(
    () =>
      new Promise(r => {
        resolve = r;
      }),
  );
  const pending = live.start('zh', 'en');
  await flush();
  await live.dispose();
  resolve({ready: true});
  await pending;
  expect(native.startMic).not.toHaveBeenCalled();
  expect(api.post).toHaveBeenCalledTimes(1);
  expect(live.state.status).toBe('idle');
});
test('denied microphone permission never creates a server session', async () => {
  (PermissionsAndroid.request as jest.Mock).mockResolvedValue(
    PermissionsAndroid.RESULTS.DENIED,
  );
  await live.start('zh', 'en');
  expect(api.post).not.toHaveBeenCalled();
  expect(native.startMic).not.toHaveBeenCalled();
  expect(live.state.error).toContain('麦克风权限');
});

test('iOS delegates microphone permission to its native bridge without Android APIs', async () => {
  jest.replaceProperty(Platform, 'OS', 'ios');
  await started();
  expect(PermissionsAndroid.request).not.toHaveBeenCalled();
  expect(native.startMic).toHaveBeenCalledTimes(1);
  await live.stop();
});

test('a disconnected session can be closed locally without restarting the microphone', async () => {
  const socket = await started();
  socket.onclose();
  await flush();
  expect(live.state.status).toBe('interrupted');
  await live.closeLocal();
  expect(live.state.status).toBe('closed');
  expect(live.state.error).toContain('核对保存状态');
  expect(native.startMic).toHaveBeenCalledTimes(1);
});
