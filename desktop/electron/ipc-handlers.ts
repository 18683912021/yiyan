import { ipcMain, clipboard, desktopCapturer, dialog, BrowserWindow, app, shell, type IpcMainInvokeEvent } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { mainWindow, showMainWindow } from './main.js';
import { getQuickWindow, openQuickWindow } from './windows/quick-window.js';
import { getOverlayWindow, createOverlayWindow, destroyOverlayWindow } from './windows/overlay-window.js';
import { assertMainSender } from './translation/ipc.js';

const storagePath = () => path.join(app.getPath('userData'), 'preferences.json');
function readStorage(): Record<string, string> {
  try {
    const value: unknown = JSON.parse(fs.readFileSync(storagePath(), 'utf8'));
    if (value && typeof value === 'object' && !Array.isArray(value)) return Object.fromEntries(Object.entries(value).filter(([, item]) => typeof item === 'string'));
  } catch { /* A new or unreadable profile starts with empty preferences. */ }
  return {};
}
function validKey(key: string): void {
  if (typeof key !== 'string' || !/^[a-zA-Z0-9:_-]{1,160}$/.test(key) || ['__proto__', 'constructor', 'prototype'].includes(key)) throw new Error('设置键无效');
}
function saveStorage(value: Record<string, string>): void {
  const destination = storagePath();
  fs.writeFileSync(`${destination}.tmp`, JSON.stringify(value), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(`${destination}.tmp`, destination);
}

export function checkPort(port: number): Promise<boolean> {
  return new Promise(resolve => {
    const server = net.createServer();
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
    server.on('error', () => resolve(false));
  });
}

let registered = false;
export function registerIpcHandlers(): void {
  if (registered) return;
  registered = true;
  const assertQuick = (event: IpcMainInvokeEvent) => {
    const window = getQuickWindow();
    if (!window || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) throw new Error('未授权的窗口');
  };
  ipcMain.handle('quick:storage', (event, key: string) => { assertQuick(event); if (!['auth_token', 'auth_profile'].includes(key)) throw new Error('未授权的设置'); return readStorage()[key] ?? null; });
  ipcMain.handle('quick:show-main', event => { assertQuick(event); showMainWindow(); });
  ipcMain.handle('clipboard:write', (event, text: string) => {
    const windows = [mainWindow, getOverlayWindow(), getQuickWindow()];
    if (!windows.some(window => window && !window.isDestroyed() && event.sender === window.webContents && event.senderFrame === window.webContents.mainFrame)) throw new Error('未授权的窗口');
    if (typeof text !== 'string' || text.length > 100000) throw new Error('复制内容无效或过长');
    clipboard.writeText(text);
  });
  function handle<T extends unknown[]>(channel: string, callback: (event: IpcMainInvokeEvent, ...args: T) => unknown): void {
    ipcMain.handle(channel, (event, ...args: T) => { assertMainSender(event); return callback(event, ...args); });
  }
  handle('storage:get', (_event, key: string) => { validKey(key); return readStorage()[key] ?? null; });
  handle('storage:set', (_event, key: string, value: string) => {
    validKey(key); if (typeof value !== 'string' || value.length > 1000000) throw new Error('设置值无效');
    saveStorage({ ...readStorage(), [key]: value });
  });
  handle('storage:remove', (_event, key: string) => { validKey(key); const values = readStorage(); delete values[key]; saveStorage(values); });
  handle('window:quit', () => { setImmediate(() => app.quit()); return { ok: true }; });
  handle('window:run-in-background', () => { mainWindow?.hide(); });
  handle('window:open-overlay', () => { createOverlayWindow(); });
  handle('window:capture-screens', async () => {
    mainWindow?.hide();
    try {
      await new Promise(resolve => setTimeout(resolve, 300));
      const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 2560, height: 1600 } });
      const images = sources.filter(source => !source.thumbnail.isEmpty()).map(source => ({ id: source.id, name: source.name, dataUrl: source.thumbnail.toDataURL() }));
      if (!images.length) throw new Error('SCREEN_PERMISSION_REQUIRED');
      return images;
    } finally { showMainWindow(); }
  });
  handle('window:open-quick', () => { openQuickWindow(); });
  handle('window:close-overlay', () => { destroyOverlayWindow(); });
  handle('window:toggle-overlay', () => { if (getOverlayWindow()) destroyOverlayWindow(); else createOverlayWindow(); });
  handle('window:set-always-on-top', (_event, value: boolean) => { mainWindow?.setAlwaysOnTop(value === true); });
  // Kept for compile compatibility with the retired UI; translation is shareable.
  handle('window:toggle-content-protection', () => false);
  handle('window:get-content-protection', () => false);
  handle('window:open-external', async (_event, url: string) => {
    try {
      const parsed = new URL(url);
      if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) return { ok: false };
      await shell.openExternal(parsed.href); return { ok: true };
    } catch { return { ok: false }; }
  });
  handle('file:save', async (event, data: Uint8Array, defaultName: string) => {
    if (!(data instanceof Uint8Array) || data.length > 20 * 1024 * 1024 || typeof defaultName !== 'string') throw new Error('导出文件无效或过大');
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window) return null;
    const result = await dialog.showSaveDialog(window, { defaultPath: path.basename(defaultName), filters: [{ name: '翻译记录', extensions: ['txt', 'srt', 'vtt', 'md'] }] });
    if (result.canceled || !result.filePath) return null;
    await fs.promises.writeFile(result.filePath, data);
    return result.filePath;
  });

}
