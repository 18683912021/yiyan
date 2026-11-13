import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BrowserWindow, DisplayMediaRequestHandlerHandlerRequest, WebFrameMain } from 'electron';
import type { CaptureCapabilities } from '../translation/contracts.js';

const mocks = vi.hoisted(() => ({
  check: vi.fn(), request: vi.fn(), display: vi.fn(), capabilities: vi.fn(),
}));
vi.mock('electron', () => ({
  app: { isPackaged: true }, BrowserWindow: vi.fn(),
  session: { defaultSession: { setPermissionCheckHandler: mocks.check, setPermissionRequestHandler: mocks.request, setDisplayMediaRequestHandler: mocks.display } },
}));
vi.mock('../translation/capture-capabilities.js', () => ({ captureCapabilities: mocks.capabilities }));
import { allowMediaPermissions } from './main-window.js';

const supported: CaptureCapabilities = { platform: 'darwin', system_picker_available: false, system_audio_available: true, system_audio_backend: 'core-audio-tap' };
const mainFrame = {} as WebFrameMain;
const request: DisplayMediaRequestHandlerHandlerRequest = { frame: mainFrame, securityOrigin: 'file://', audioRequested: true, videoRequested: true, userGesture: true };
let destroyed = false;
const window = { isDestroyed: () => destroyed, webContents: { isDestroyed: () => false, mainFrame } } as unknown as BrowserWindow;
const response = (patch: Partial<DisplayMediaRequestHandlerHandlerRequest> = {}) => {
  const callback = vi.fn();
  mocks.display.mock.calls[0][0]({ ...request, ...patch }, callback);
  expect(callback).toHaveBeenCalledTimes(1);
  return callback.mock.calls[0][0];
};

describe('Mac native system audio permission routing', () => {
  beforeEach(() => {
    vi.clearAllMocks(); destroyed = false;
    mocks.capabilities.mockReturnValue(supported);
    allowMediaPermissions(() => window);
  });
  it('bypasses Electron 43 video-only picker and explicitly grants loopback with only our own frame', () => {
    expect(mocks.display.mock.calls[0][1]).toEqual({ useSystemPicker: false });
    expect(response()).toEqual({ video: mainFrame, audio: 'loopback' });
  });
  it('rejects iframe, overlay and detached-frame requests even with an identical origin', () => {
    expect(response({ frame: {} as WebFrameMain })).toEqual({});
    expect(response({ frame: null })).toEqual({});
  });
  it('does not turn a video-only request into a system-audio grant', () => {
    expect(response({ audioRequested: false })).toEqual({});
    expect(response({ videoRequested: false })).toEqual({});
  });
  it('rejects a request after the main window closes', () => {
    destroyed = true;
    expect(response()).toEqual({});
  });
  it('leaves Windows native WASAPI and unsupported platforms outside display-media capture', () => {
    mocks.capabilities.mockReturnValue({ ...supported, platform: 'win32', system_audio_backend: 'wasapi' });
    expect(response()).toEqual({});
    mocks.capabilities.mockReturnValue({ ...supported, system_audio_available: false });
    expect(response()).toEqual({});
  });
});
