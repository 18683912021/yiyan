import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const native = vi.hoisted(() => ({ factory: vi.fn() }));
vi.mock('node:module', () => ({ createRequire: () => () => ({ WasapiLoopback: function () { return native.factory(); } }) }));
import { NativeSystemCapture } from './native-capture';
let callback: (error: Error | null, data: Buffer, age?: number) => void;
function addon(overrides = {}) { return { channels: 2, sampleRate: 48000, bitsPerSample: 16, isFloat: false, stop: vi.fn(), start: vi.fn(fn => { callback = fn; return true; }), ...overrides }; }
beforeEach(() => { vi.stubGlobal('process', { platform: 'win32' }); native.factory.mockReset(); });
afterEach(() => vi.unstubAllGlobals());
describe('Windows capture boundary (simulated WASAPI)', () => {
  it('reuses prepared devices and releases a failed start', () => {
    const device = addon({ start: vi.fn(() => false) }); native.factory.mockReturnValue(device);
    const capture = new NativeSystemCapture(); capture.prepare(); capture.prepare();
    expect(native.factory).toHaveBeenCalledOnce(); expect(() => capture.start(vi.fn(), vi.fn())).toThrow('未能开始'); expect(device.stop).toHaveBeenCalledOnce();
  });
  it.each([{ channels: 0 }, { sampleRate: 0 }, { isFloat: true, bitsPerSample: 64 }, { bitsPerSample: 8 }])('rejects unsupported device metadata %j', format => {
    const device = addon(format); native.factory.mockReturnValue(device); const capture = new NativeSystemCapture();
    expect(() => capture.prepare()).toThrow('PCM'); expect(device.stop).toHaveBeenCalledOnce();
  });
  it('normalizes stereo PCM, bounds invalid timestamps, and ignores late callbacks after stop', () => {
    const device = addon(); native.factory.mockReturnValue(device); const capture = new NativeSystemCapture(); const frame = vi.fn(); const error = vi.fn();
    capture.start(frame, error); callback(null, Buffer.alloc(480 * 4), NaN);
    expect(frame.mock.calls[0]![0]).toHaveLength(160 * 2); expect(Number.isFinite(frame.mock.calls[0]![1])).toBe(true);
    callback(null, Buffer.alloc(3)); expect(error).toHaveBeenCalledWith(expect.any(Error));
    capture.stop(); callback(null, Buffer.alloc(480 * 4)); expect(frame).toHaveBeenCalledOnce();
  });
  it('releases an addon whose start throws', () => {
    const device = addon({ start: vi.fn(() => { throw new Error('device removed'); }) }); native.factory.mockReturnValue(device);
    const capture = new NativeSystemCapture(); expect(() => capture.start(vi.fn(), vi.fn())).toThrow('device removed'); expect(device.stop).toHaveBeenCalledOnce();
  });
});
