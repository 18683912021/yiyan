import {native} from './native/mobile';
// A physical Android device uses adb reverse tcp:8010 tcp:8010 during local development.
export let API_BASE = __DEV__ ? 'http://127.0.0.1:8010' : 'https://yiyan.iyouzi.cc';
export let STREAM_URL = API_BASE.replace(/^http/, 'ws') + '/api/ws/translation/stream';
export function validateServer(value: string): string {
  const match = /^(https?):\/\/([a-z0-9.-]+)(?::([0-9]{1,5}))?(?:\/api)?\/?$/i.exec(
    value.trim(),
  );
  if (!match || (match[3] && (+match[3] < 1 || +match[3] > 65535)))
    throw new Error('请输入完整的服务地址，例如 https://translate.example.com');
  const host = match[2]!.toLowerCase();
  const local =
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '10.0.2.2' ||
    /^192\.168\.\d+\.\d+$/.test(host) ||
    /^10\.\d+\.\d+\.\d+$/.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\.\d+\.\d+$/.test(host);
  if (match[1]!.toLowerCase() === 'http' && !local)
    throw new Error('公网服务请使用 HTTPS');
  return `${match[1]!.toLowerCase()}://${host}${
    match[3] ? ':' + match[3] : ''
  }`;
}
function apply(value: string) {
  API_BASE = validateServer(value);
  STREAM_URL = API_BASE.replace(/^http/, 'ws') + '/api/ws/translation/stream';
}
export async function loadServer() {
  const saved = await native.get('server');
  if (saved) apply(saved);
}
export async function saveServer(value: string) {
  const next = validateServer(value);
  await native.set('server', next);
  apply(next);
}
