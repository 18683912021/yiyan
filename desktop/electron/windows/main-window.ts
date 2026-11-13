import { BrowserWindow, app, session } from 'electron';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { captureCapabilities } from '../translation/capture-capabilities.js';
import { systemAudioStreams } from './system-audio-permission.js';

const rendererFile = path.join(__dirname, '..', '..', 'dist-renderer', 'index.html');
const development = !app.isPackaged && process.env.TRANSLATION_USE_BUILT_RENDERER !== '1';
const rendererUrl = development ? process.env.TRANSLATION_RENDERER_URL || 'http://localhost:5173' : '';
if (development) {
  const parsed = new URL(rendererUrl);
  if (!['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname) || !['http:', 'https:'].includes(parsed.protocol)) throw new Error('开发页面必须来自本机服务');
}

export function loadRenderer(window: BrowserWindow, route = '/'): void {
  if (development) void window.loadURL(`${rendererUrl.replace(/\/$/, '')}/#${route}`);
  else void window.loadFile(rendererFile, { hash: route });
}

export function protectWindowNavigation(window: BrowserWindow): void {
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, url) => {
    const allowed = development ? new URL(url).origin === new URL(rendererUrl).origin : url.split('#')[0] === pathToFileURL(rendererFile).href;
    if (!allowed) event.preventDefault();
  });
}

export function createMainWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 1280, height: 820, minWidth: 800, minHeight: 560,
    title: '译言 · 桌面翻译助手', backgroundColor: '#f5f5f0', show: false, skipTaskbar: false, icon: path.join(__dirname, '..', '..', 'assets', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload.js'), contextIsolation: true,
      nodeIntegration: false, sandbox: false, backgroundThrottling: false,
    },
  });
  protectWindowNavigation(window);
  window.once('ready-to-show', () => window.show());
  loadRenderer(window);
  return window;
}

/** Capture and user-initiated subtitle copying belong only to the trusted main renderer. */
export function allowMediaPermissions(getMainWindow: () => BrowserWindow | null): void {
  session.defaultSession.setPermissionCheckHandler((contents, permission) => contents === getMainWindow()?.webContents && (permission === 'media' || permission === 'clipboard-sanitized-write'));
  session.defaultSession.setPermissionRequestHandler((contents, permission, callback) => {
    callback(contents === getMainWindow()?.webContents && (permission === 'media' || permission === 'display-capture' || permission === 'clipboard-sanitized-write'));
  });
  session.defaultSession.setDisplayMediaRequestHandler((request, callback) => {
    const window = getMainWindow();
    const frame = window && !window.isDestroyed() && !window.webContents.isDestroyed() ? window.webContents.mainFrame : null;
    callback(systemAudioStreams(request, frame, captureCapabilities()));
  }, { useSystemPicker: false });
}
