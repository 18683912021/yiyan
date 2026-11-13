import { BrowserWindow } from 'electron';
import path from 'node:path';
import { loadRenderer, protectWindowNavigation } from './main-window.js';
let quickWindow: BrowserWindow | null = null;
export function getQuickWindow() { return quickWindow && !quickWindow.isDestroyed() ? quickWindow : null; }
export function openQuickWindow() {
  if (getQuickWindow()) { quickWindow!.show(); quickWindow!.focus(); return; }
  const window = new BrowserWindow({ width: 640, height: 530, minWidth: 420, minHeight: 400, title: '译言 · 快捷翻译',
    backgroundColor: '#f4f4f0', show: false, webPreferences: { preload: path.join(__dirname, '..', 'quick-preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false } });
  quickWindow = window;
  protectWindowNavigation(window);
  window.once('ready-to-show', () => window.show());
  window.on('closed', () => { if (quickWindow === window) quickWindow = null; });
  loadRenderer(window, '/quick');
}
export function closeQuickWindow() { getQuickWindow()?.close(); quickWindow = null; }
