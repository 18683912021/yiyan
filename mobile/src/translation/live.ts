import {useEffect, useSyncExternalStore} from 'react';
import {PermissionsAndroid, Platform} from 'react-native';
import {api} from '../api/client';
import {native} from '../native/mobile';
import {NativeSocket} from './socket';
import {STREAM_URL} from '../config';
import {applySegmentEvent, decodePCM, encodeMicFrame} from './protocol';
import type {Segment, Session} from './types';
// Hermes provides a monotonic clock even though the RN type preset omits this global.
declare const performance: {now(): number};
export interface LiveState {
  status:
    | 'idle'
    | 'preparing'
    | 'live'
    | 'pausing'
    | 'paused'
    | 'resuming'
    | 'draining'
    | 'completed'
    | 'closed'
    | 'interrupted';
  session: Session | null;
  segments: Segment[];
  error: string;
  level: number;
  elapsed: number;
  overlay: boolean;
}
const initial = (): LiveState => ({
  status: 'idle',
  session: null,
  segments: [],
  error: '',
  level: 0,
  elapsed: 0,
  overlay: false,
});
export const busyStates = new Set([
  'preparing',
  'pausing',
  'resuming',
  'draining',
]);
export const activeStates = new Set([
  'preparing',
  'live',
  'pausing',
  'paused',
  'resuming',
  'draining',
  'interrupted',
]);
export function requestId() {
  return `${Date.now().toString(36)}-${Math.random()
    .toString(36)
    .slice(2)}-${Math.random().toString(36).slice(2)}`;
}
class LiveTranslation {
  state = initial();
  private subscribers = new Set<() => void>();
  private socket: NativeSocket | null = null;
  private waiters = new Set<{
    type: string;
    id?: string;
    resolve: (data: any) => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }>();
  private listeners: {remove(): void}[] = [];
  private sequence = 0;
  private captureOrigin = 0;
  private clockOrigin = 0;
  private epoch = 0;
  private eventSeq = 0;
  private chunks = new Map<string, number>();
  private accepting = false;
  private operation = false;
  private generation = 0;
  subscribe = (callback: () => void) => {
    this.subscribers.add(callback);
    return () => this.subscribers.delete(callback);
  };
  snapshot = () => this.state;
  private publish(patch: Partial<LiveState>) {
    this.state = {...this.state, ...patch};
    this.subscribers.forEach(fn => fn());
  }
  mount() {
    if (this.listeners.length) return;
    this.listeners = [
      native.on<{pcm: string; offsetMs: number; level: number}>(
        'MicFrame',
        frame => {
          if (
            !this.accepting ||
            !this.state.session ||
            this.socket?.readyState !== 1
          )
            return;
          const offset = Math.round(
            (this.captureOrigin + frame.offsetMs) * 1000,
          );
          try {
            this.socket.send(
              encodeMicFrame(
                this.state.session.session_id,
                this.sequence++,
                offset,
                decodePCM(frame.pcm),
              ),
            );
          } catch {
            void this.interrupt('连接中断，麦克风已关闭');
            return;
          }
          if (
            Math.floor(frame.offsetMs / 200) !==
            Math.floor((frame.offsetMs - 40) / 200)
          )
            this.publish({
              level: frame.level,
              elapsed: this.captureOrigin + frame.offsetMs,
            });
        },
      ),
      native.on<{message: string}>('MicInterrupted', event => {
        void this.interrupt(event.message);
      }),
      native.on<{enabled: boolean}>('OverlayChanged', event =>
        this.publish({overlay: event.enabled}),
      ),
    ];
  }
  private wait(type: string, id?: string, timeout = 30000) {
    return new Promise<any>((resolve, reject) => {
      const waiter = {
        type,
        id,
        resolve,
        reject,
        timer: setTimeout(() => {
          this.waiters.delete(waiter);
          reject(new Error('服务响应超时，麦克风已关闭，请重试'));
        }, timeout),
      };
      this.waiters.add(waiter);
    });
  }
  private rejectWaiters(message: string) {
    for (const waiter of this.waiters) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error(message));
    }
    this.waiters.clear();
  }
  private async command(type: string, response: string) {
    if (this.socket?.readyState !== 1)
      throw new Error('连接已断开，请重新连接');
    const id = requestId();
    const pending = this.wait(response, id, 35000);
    this.socket.send(
      JSON.stringify({
        type,
        command_id: id,
        session_id: this.state.session!.session_id,
      }),
    );
    return pending;
  }
  private handle(message: any) {
    if (
      message.session_id &&
      message.session_id !== this.state.session?.session_id
    )
      return;
    if (typeof message.connection_epoch === 'number') {
      if (message.connection_epoch < this.epoch) return;
      if (message.connection_epoch > this.epoch) {
        this.epoch = message.connection_epoch;
        this.eventSeq = 0;
        this.chunks.clear();
      }
    }
    if (typeof message.event_seq === 'number') {
      if (
        message.event_seq <= this.eventSeq &&
        message.type !== 'session.snapshot'
      )
        return;
      this.eventSeq = message.event_seq;
    }
    if (message.type === 'session.error' || message.type === 'error') {
      const error = message.message || '翻译服务暂时不可用';
      this.rejectWaiters(error);
      void this.interrupt(error, false);
      return;
    }
    let segments = this.state.segments;
    if (message.type === 'session.snapshot')
      segments = (message.segments ?? []).slice(-600);
    else if (message.segment || message.type === 'translation.delta') {
      if (message.type === 'translation.delta') {
        const key = message.segment_id + ':' + message.request_id;
        if (
          !Number.isInteger(message.chunk_index) ||
          message.chunk_index <= (this.chunks.get(key) ?? -1)
        )
          return;
        this.chunks.set(key, message.chunk_index);
      }
      segments = applySegmentEvent(segments, message);
    }
    this.publish({
      segments,
      ...(message.session ? {session: message.session} : {}),
    });
    for (const waiter of this.waiters)
      if (
        message.type === waiter.type &&
        (!message.command_id || !waiter.id || waiter.id === message.command_id)
      ) {
        clearTimeout(waiter.timer);
        this.waiters.delete(waiter);
        waiter.resolve(message);
      }
    if (message.type === 'session.completed') {
      this.accepting = false;
      void native.stopMic();
      this.publish({status: 'completed', level: 0, overlay: false});
    }
    if (message.type === 'session.draining') {
      this.accepting = false;
      void native.stopMic();
      this.publish({status: 'draining', level: 0});
    }
  }
  private async connect(resume: boolean, initialize = true) {
    this.close();
    const token = await native.get('auth_token');
    if (!token) throw new Error('请重新登录');
    const socket = new NativeSocket(STREAM_URL, token);
    this.socket = socket;
    const ready = this.wait('ready', undefined, 12000);
    socket.onopen = () => {
      if (this.socket === socket)
        socket.send(
          JSON.stringify({type: 'client.hello', protocol: 'translation.v1'}),
        );
    };
    socket.onmessage = event => {
      if (this.socket !== socket || typeof event.data !== 'string') return;
      try {
        this.handle(JSON.parse(event.data));
      } catch {}
    };
    const lost = () => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.accepting = false;
      void native.stopMic();
      this.rejectWaiters('连接已断开，请检查网络后继续');
      if (this.state.status !== 'completed')
        this.publish({
          status: 'interrupted',
          error:
            '连接已断开，麦克风已关闭。已收到的字幕仍保留，可重连继续或结束会话',
          level: 0,
          overlay: false,
        });
    };
    socket.onerror = lost;
    socket.onclose = lost;
    await ready;
    if (!initialize) return;
    await this.command(
      resume ? 'session.resume' : 'session.start',
      resume ? 'session.resumed' : 'session.started',
    );
  }
  private close() {
    const socket = this.socket;
    this.socket = null;
    if (socket) {
      socket.onclose = null;
      socket.onerror = null;
      socket.onmessage = null;
      socket.close();
    }
    this.rejectWaiters('连接已关闭');
  }
  private async microphone() {
    this.captureOrigin = Math.max(0, performance.now() - this.clockOrigin);
    await native.startMic();
    this.accepting = true;
    this.publish({status: 'live', error: ''});
  }
  async start(source: string, target: string, glossary?: string) {
    if (this.operation || activeStates.has(this.state.status)) return;
    const run = this.generation;
    this.operation = true;
    this.mount();
    this.publish({...initial(), status: 'preparing'});
    try {
      if (source === target) throw new Error('请选择不同的源语言和目标语言');
      if (Platform.OS === 'android') {
        const permission = await PermissionsAndroid.request(
          PermissionsAndroid.PERMISSIONS.RECORD_AUDIO,
          {
            title: '允许译言使用麦克风',
            message:
              '用于实时识别你周围的声音并翻译。不会采集系统音频或通话录音。',
            buttonPositive: '继续',
            buttonNegative: '取消',
          },
        );
        if (run !== this.generation) return;
        if (permission !== PermissionsAndroid.RESULTS.GRANTED)
          throw new Error(
            permission === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN
              ? '麦克风权限已关闭，请到系统设置中允许后重试'
              : '未获得麦克风权限，你仍可使用文字翻译',
          );
      }
      const preflight = await api.post<any>(
        '/api/translation/preflight',
        {},
        true,
        {timeoutMs: 30000},
      );
      if (run !== this.generation) return;
      if (!preflight.ready)
        throw new Error(
          !preflight.asr?.reachable
            ? preflight.asr?.message || '语音服务暂不可用'
            : preflight.translation?.message || '翻译服务暂不可用',
        );
      const session = await api.post<Session>(
        '/api/translation/sessions',
        {
          title: '手机翻译 · ' + new Date().toLocaleDateString(),
          tracks: [
            {source: 'mic', source_language: source, target_language: target},
          ],
          glossary_id: glossary || null,
          client_request_id: requestId(),
        },
        true,
      );
      if (run !== this.generation) {
        await api
          .del('/api/translation/sessions/' + session.session_id, true)
          .catch(() => {});
        return;
      }
      this.publish({session});
      this.sequence = 0;
      this.epoch = 0;
      this.eventSeq = 0;
      this.chunks.clear();
      this.clockOrigin = performance.now();
      await this.connect(false);
      if (run !== this.generation) return;
      await this.microphone();
    } catch (error) {
      if (run === this.generation) await this.fail(error);
    } finally {
      this.operation = false;
    }
  }
  private async fail(error: unknown) {
    this.accepting = false;
    await native.stopMic().catch(() => {});
    if (this.socket?.readyState === 1 && this.state.session)
      await this.command('session.stop', 'session.completed').catch(() => {});
    this.close();
    this.publish({
      status:
        this.state.status === 'completed'
          ? 'completed'
          : this.state.session
          ? 'interrupted'
          : 'idle',
      level: 0,
      overlay: false,
      error: error instanceof Error ? error.message : '操作未完成，请重试',
    });
  }
  async pause() {
    if (this.operation || this.state.status !== 'live') return;
    this.operation = true;
    this.accepting = false;
    this.publish({status: 'pausing', level: 0, overlay: false});
    try {
      await native.stopMic();
      await this.command('session.pause', 'session.paused');
      this.publish({status: 'paused'});
    } catch (error) {
      this.close();
      this.publish({status: 'interrupted', error: (error as Error).message});
    } finally {
      this.operation = false;
    }
  }
  async resume() {
    if (
      this.operation ||
      !['paused', 'interrupted'].includes(this.state.status)
    )
      return;
    const run = this.generation;
    this.operation = true;
    this.publish({status: 'resuming', error: ''});
    try {
      if (this.socket?.readyState === 1)
        await this.command('session.resume', 'session.resumed');
      else await this.connect(true);
      if (run !== this.generation) return;
      await this.microphone();
    } catch (error) {
      if (run === this.generation) await this.fail(error);
    } finally {
      this.operation = false;
    }
  }
  async stop() {
    if (
      this.operation ||
      !this.state.session ||
      this.state.status === 'completed'
    )
      return;
    this.operation = true;
    this.accepting = false;
    this.publish({status: 'draining', level: 0, overlay: false});
    try {
      await native.stopMic();
      if (this.socket?.readyState !== 1) await this.connect(true, false);
      await this.command('session.stop', 'session.completed');
      this.close();
      this.publish({status: 'completed', error: ''});
    } catch (error) {
      this.close();
      this.publish({
        status: 'interrupted',
        error: (error as Error).message + '。可在资料库查看服务器已保存的内容',
      });
    } finally {
      this.operation = false;
    }
  }
  async interrupt(message: string, pause = true) {
    this.accepting = false;
    await native.stopMic().catch(() => {});
    if (this.state.status === 'completed' || this.state.status === 'idle')
      return;
    if (pause && !this.operation && this.state.status === 'live')
      await this.pause();
    this.publish({error: message, level: 0, overlay: false});
    if (!pause) {
      this.close();
      this.publish({status: 'interrupted'});
    }
  }
  async overlay(enabled: boolean) {
    if (enabled && Platform.OS !== 'android')
      throw new Error('请使用 App 内全屏字幕，iOS 不支持这种悬浮窗');
    if (enabled && this.state.status !== 'live')
      throw new Error('开始翻译后再开启悬浮字幕');
    if (enabled && !(await native.overlayAllowed())) {
      await native.requestOverlay();
      throw new Error('请允许“显示在其他应用上层”，返回后继续翻译并重新开启');
    }
    if (enabled && Number(Platform.Version) >= 33) {
      const grant = await PermissionsAndroid.request(
        PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS,
      );
      if (grant !== PermissionsAndroid.RESULTS.GRANTED)
        throw new Error('请允许通知，以便随时停止后台麦克风');
    }
    await native.setOverlay(enabled);
    this.publish({overlay: enabled});
  }
  async closeLocal() {
    if (this.operation) return;
    this.accepting = false;
    await native.stopMic();
    this.close();
    this.publish({
      status: 'closed',
      overlay: false,
      level: 0,
      error:
        '本机会话已关闭。已接收的字幕仍保留在服务器，请到资料库核对保存状态。',
    });
  }
  async dispose() {
    this.generation++;
    this.accepting = false;
    await native.stopMic().catch(() => {});
    this.close();
    this.listeners.forEach(x => x.remove());
    this.listeners = [];
    this.publish(initial());
  }
}
export const live = new LiveTranslation();
export function useLive() {
  useEffect(() => {
    live.mount();
  }, []);
  return useSyncExternalStore(live.subscribe, live.snapshot, live.snapshot);
}
