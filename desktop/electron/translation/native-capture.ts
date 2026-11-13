import { normalizePcm, floatToPcm16 } from '../audio/pcm-normalizer.js';
import { createRequire } from 'node:module';

interface WasapiAddon {
  sampleRate: number; channels: number; isFloat: boolean; bitsPerSample: number;
  start(callback: (error: Error | null, data: Buffer, ageMs?: number) => void): boolean | void;
  stop(): void;
}

export interface SystemCapture { prepare?(): void; start(onFrame: (data: Buffer, capturedAtMs: number) => void, onError: (error: Error) => void): void; stop(): void }
export const monotonicNow = (): number => performance.timeOrigin + performance.now();

export class NativeSystemCapture implements SystemCapture {
  private addon: WasapiAddon | null = null;
  prepare(): void {
    if (process.platform !== 'win32') return;
    if (this.addon) return;
    const nativeRequire = createRequire(__filename);
    const { WasapiLoopback } = nativeRequire('../audio/native/build/Release/wasapi_loopback.node') as { WasapiLoopback: new () => WasapiAddon };
    this.addon = new WasapiLoopback();
    if (!Number.isInteger(this.addon.channels) || this.addon.channels < 1 || this.addon.channels > 32 || !Number.isFinite(this.addon.sampleRate) || this.addon.sampleRate < 8000 || this.addon.sampleRate > 384000 || (this.addon.isFloat ? this.addon.bitsPerSample !== 32 : ![16, 24, 32].includes(this.addon.bitsPerSample))) {
      this.stop();
      throw new Error('当前输出设备的 PCM 格式暂不支持');
    }
  }
  start(onFrame: (data: Buffer, capturedAtMs: number) => void, onError: (error: Error) => void): void {
    if (process.platform !== 'win32') return;
    if (!this.addon) this.prepare();
    const addon = this.addon!;
    try {
    const started = addon.start((error, data, ageMs = 0) => {
      if (this.addon !== addon) return;
      if (error) { onError(error); return; }
      try {
        let pcm = Buffer.from(data);
        if (!pcm.length) return;
        if (pcm.length % (addon.channels * addon.bitsPerSample / 8)) throw new Error('系统音频数据不完整，请重新选择输出设备');
        if (addon.isFloat) {
          // Copy makes the view aligned even if the native buffer is a sliced allocation.
          const samples = new Float32Array(pcm.length / 4);
          for (let i = 0; i < samples.length; i++) samples[i] = pcm.readFloatLE(i * 4);
          pcm = floatToPcm16(samples);
        } else if (addon.bitsPerSample !== 16) {
          const width = addon.bitsPerSample / 8;
          if (![3, 4].includes(width)) throw new Error('当前输出设备的 PCM 格式暂不支持');
          const out = Buffer.alloc(pcm.length / width * 2);
          for (let i = 0; i < out.length / 2; i++) out.writeInt16LE(pcm.readIntLE(i * width, width) >> (addon.bitsPerSample - 16), i * 2);
          pcm = out;
        }
        const normalized = normalizePcm(pcm, addon.sampleRate || 48000, addon.channels || 2);
        if (normalized.length) onFrame(normalized, monotonicNow() - (Number.isFinite(ageMs) ? Math.max(0, ageMs) : 0));
      } catch (caught) { onError(caught instanceof Error ? caught : new Error('系统音频转换失败')); }
    });
    if (started === false) throw new Error('系统音频未能开始采集，请检查输出设备后重试');
    } catch (error) { this.stop(); throw error; }
  }
  stop(): void { const addon = this.addon; this.addon = null; addon?.stop(); }
}
