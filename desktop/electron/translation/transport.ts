import { EventEmitter } from 'node:events';
import WebSocket, { type RawData } from 'ws';

/** A text message is frequently delivered as a Buffer by the Node ws client. */
export function decodeMessage(data: RawData, isBinary: boolean): Record<string, unknown> | null {
  if (isBinary) return null;
  try {
    const text = Array.isArray(data) ? Buffer.concat(data).toString('utf8') : Buffer.from(data as ArrayBuffer).toString('utf8');
    const value: unknown = JSON.parse(text);
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch { return null; }
}

export interface TranslationTransport extends EventEmitter {
  connect(url: string, token: string): Promise<void>;
  send(message: object): void;
  sendAudio(frame: Buffer): boolean;
  close(): void;
}

export class TranslationConnectionError extends Error {
  constructor(message: string, readonly retryable: boolean, readonly status?: number) { super(message); this.name = 'TranslationConnectionError'; }
}

/** The manager owns reconnect and business readiness, this class only owns a socket. */
export class SocketTransport extends EventEmitter implements TranslationTransport {
  private socket: WebSocket | null = null;
  private generation = 0;
  private cancelConnect: (() => void) | null = null;
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private pongDeadline: ReturnType<typeof setTimeout> | null = null;
  constructor(private readonly heartbeatIntervalMs = 15000, private readonly pongTimeoutMs = 10000) { super(); }

  async connect(url: string, token: string): Promise<void> {
    this.close();
    const generation = ++this.generation;
    const parsed = new URL(url);
    if (!['ws:', 'wss:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) {
      throw new Error('翻译服务地址必须是无凭据和查询参数的 WS/WSS 地址');
    }
    if (!token || token.length > 8192 || /[\r\n]/.test(token)) throw new Error('登录凭据无效，请重新登录');
    const socket = new WebSocket(url, { headers: { Authorization: `Bearer ${token}` }, handshakeTimeout: 10000, maxPayload: 2 * 1024 * 1024 });
    this.socket = socket;
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const settle = (error?: Error) => {
        if (settled) return;
        settled = true;
        this.cancelConnect = null;
        if (error) reject(error); else resolve();
      };
      this.cancelConnect = () => settle(new Error('连接已取消'));
      socket.on('open', () => {
        if (generation !== this.generation) return;
        this.heartbeat = setInterval(() => {
          if (generation !== this.generation || socket.readyState !== WebSocket.OPEN || this.pongDeadline) return;
          socket.ping();
          this.pongDeadline = setTimeout(() => { this.pongDeadline = null; socket.terminate(); }, this.pongTimeoutMs);
          this.pongDeadline.unref();
        }, this.heartbeatIntervalMs);
        this.heartbeat.unref();
        settle();
      });
      socket.on('pong', () => { if (generation === this.generation && this.pongDeadline) { clearTimeout(this.pongDeadline); this.pongDeadline = null; } });
      socket.on('message', (data, isBinary) => {
        if (generation !== this.generation) return;
        const message = decodeMessage(data, isBinary);
        if (message) this.emit('message', message);
      });
      socket.on('error', () => settle(new Error('无法连接翻译服务，请检查网络和登录状态')));
      socket.on('unexpected-response', (_request, response) => {
        const status = response.statusCode ?? 0;
        const message = status === 401 ? '登录已失效，请重新登录后开始翻译'
          : status === 403 ? '登录已失效或无权访问翻译服务，请重新登录并检查服务地址'
            : status === 404 ? '翻译 WebSocket 接口不存在，请检查后端版本和服务地址'
              : status === 429 ? '翻译连接过多，请稍后重试'
                : `翻译服务连接被拒绝（HTTP ${status || '未知'}），请检查后端与代理配置`;
        settle(new TranslationConnectionError(message, status === 429 || status >= 500, status));
        response.resume();
        socket.terminate();
      });
      socket.on('close', (code) => {
        if (generation !== this.generation) return;
        this.clearHeartbeat();
        this.socket = null;
        settle(new Error('翻译连接已关闭'));
        this.emit('closed', code);
      });
    });
  }

  send(message: object): void {
    if (this.socket?.readyState !== WebSocket.OPEN) throw new Error('翻译服务未连接');
    this.socket.send(JSON.stringify(message));
  }

  sendAudio(frame: Buffer): boolean {
    // Bound latency and memory. Dropped live audio is explicitly surfaced by the manager.
    if (this.socket?.readyState !== WebSocket.OPEN || this.socket.bufferedAmount > 256 * 1024) return false;
    this.socket.send(frame);
    return true;
  }

  close(): void {
    this.generation += 1;
    this.clearHeartbeat();
    this.cancelConnect?.();
    const socket = this.socket;
    this.socket = null;
    if (!socket) return;
    socket.removeAllListeners();
    socket.on('error', () => {});
    if (socket.readyState === WebSocket.OPEN) socket.close(1000, 'client_close');
    else socket.terminate();
  }

  private clearHeartbeat(): void {
    if (this.heartbeat) { clearInterval(this.heartbeat); this.heartbeat = null; }
    if (this.pongDeadline) { clearTimeout(this.pongDeadline); this.pongDeadline = null; }
  }
}
