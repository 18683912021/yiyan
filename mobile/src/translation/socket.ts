import {NativeModules} from 'react-native';
import {native} from '../native/mobile';
import {encodeBase64} from './protocol';
let counter = 0;
/** Same event shape as WebSocket, with native OkHttp queue limits and ping timeouts. */
export class NativeSocket {
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((event: {data: string}) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  private id = String(++counter);
  private subscription: {remove(): void};
  constructor(url: string, token: string) {
    this.subscription = native.on<{id: string; type: string; data: string}>(
      'TranslationWire',
      event => {
        if (event.id !== this.id) return;
        if (event.type === 'open') {
          this.readyState = 1;
          this.onopen?.();
        } else if (event.type === 'message')
          this.onmessage?.({data: event.data});
        else {
          this.readyState = 3;
          this.subscription.remove();
          this.onclose?.();
        }
      },
    );
    void NativeModules.AudioCapture.connectWire(this.id, url, token).catch(
      () => {
        this.readyState = 3;
        this.subscription.remove();
        this.onerror?.();
      },
    );
  }
  send(data: string | ArrayBuffer) {
    if (this.readyState !== 1) throw new Error('连接已关闭');
    if (typeof data === 'string') NativeModules.AudioCapture.sendWire(data);
    else
      NativeModules.AudioCapture.sendAudio(encodeBase64(new Uint8Array(data)));
  }
  close() {
    if (this.readyState !== 3) NativeModules.AudioCapture.closeWire();
    this.readyState = 3;
    this.subscription.remove();
  }
}
