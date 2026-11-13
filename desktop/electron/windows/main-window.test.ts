import { describe, expect, it, vi } from 'vitest';
import type { BrowserWindow } from 'electron';
const handlers = vi.hoisted(() => ({ setPermissionCheckHandler: vi.fn(), setPermissionRequestHandler: vi.fn(), setDisplayMediaRequestHandler: vi.fn() }));
vi.mock('electron', () => ({ app: { isPackaged: true }, BrowserWindow: vi.fn(), session: { defaultSession: handlers } }));
import { allowMediaPermissions } from './main-window.js';

describe('trusted renderer permissions', () => {
  it('allows copying subtitle text from the main window while denying clipboard reads and other windows', () => {
    const mainContents = {}; const overlayContents = {};
    allowMediaPermissions(() => ({ webContents: mainContents }) as BrowserWindow);
    const check = handlers.setPermissionCheckHandler.mock.calls[0]![0];
    const request = handlers.setPermissionRequestHandler.mock.calls[0]![0];
    expect(check(mainContents, 'clipboard-sanitized-write')).toBe(true);
    expect(check(mainContents, 'clipboard-read')).toBe(false);
    expect(check(overlayContents, 'clipboard-sanitized-write')).toBe(false);
    const allowed = vi.fn(); const denied = vi.fn();
    request(mainContents, 'clipboard-sanitized-write', allowed);
    request(overlayContents, 'media', denied);
    expect(allowed).toHaveBeenCalledWith(true); expect(denied).toHaveBeenCalledWith(false);
  });
});
