import './user-data.js';
import path from 'node:path';
import { app, BrowserWindow, dialog, globalShortcut, Menu } from 'electron';
import { createMainWindow, allowMediaPermissions } from './windows/main-window.js';
import { createOverlayWindow, destroyOverlayWindow, getOverlayWindow, setSubtitlePreferences } from './windows/overlay-window.js';
import { registerIpcHandlers } from './ipc-handlers.js';
import { registerTranslationIpc } from './translation/ipc.js';
import { translationSession } from './translation/session-manager.js';
import { createTray, destroyTray } from './tray.js';
import { installDevelopmentShutdown } from './development-shutdown.js';
import { openQuickWindow, closeQuickWindow } from './windows/quick-window.js';

export let mainWindow: BrowserWindow | null = null;
let quitting = false;
let finishingQuit = false;

export function showMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    mainWindow = createMainWindow();
    mainWindow.on('close', event => { if (!quitting) { event.preventDefault(); app.quit(); } });
    mainWindow.on('closed', () => { mainWindow = null; });
    mainWindow.webContents.on('render-process-gone', () => { void translationSession.captureHostLost(); });
    mainWindow.webContents.on('did-start-navigation', details => {
      if (details.isMainFrame && !details.isSameDocument) void translationSession.captureHostLost();
    });
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

export function toggleSubtitleWindow(): void {
  if (getOverlayWindow()) destroyOverlayWindow(); else createOverlayWindow();
}

export function togglePause(): void {
  const state = translationSession.getSnapshot().status;
  const operation = state === 'paused' ? translationSession.resume() : state === 'live' ? translationSession.pause() : null;
  operation?.catch(error => translationSession.reportIssue(error instanceof Error ? error.message : '会话操作失败'));
}

app.setName('译言');
// One profile owns capture, shortcuts and writes; a second launch focuses it.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
app.on('second-instance', () => { if (app.isReady()) showMainWindow(); });
app.whenReady().then(async () => {
  if (process.platform === 'darwin') {
    app.setActivationPolicy('regular');
    await app.dock?.show();
    app.dock?.setIcon(path.join(__dirname, '..', 'assets', 'icon.png'));
    app.dock?.setMenu(Menu.buildFromTemplate([{ label: '打开译言', click: showMainWindow }, { label: '退出译言', click: () => app.quit() }]));
  }
  const applicationMenu = { label: '译言', submenu: [{ label: '打开主窗口', click: showMainWindow }, { label: '后台运行（保留翻译）', click: () => mainWindow?.hide() }, { type: 'separator' as const }, { label: '退出译言', role: 'quit' as const, accelerator: 'CommandOrControl+Q' }] };
  Menu.setApplicationMenu(Menu.buildFromTemplate([applicationMenu, { role: 'editMenu' }, { role: 'windowMenu' }]));
  allowMediaPermissions(() => mainWindow);
  registerIpcHandlers();
  registerTranslationIpc();
  showMainWindow();
  createTray({ show: showMainWindow, toggleSubtitle: toggleSubtitleWindow, togglePause });
  const shortcuts: [string, () => void][] = [
    ['CommandOrControl+Shift+T', toggleSubtitleWindow],
    ['CommandOrControl+Shift+Y', openQuickWindow],
    ['CommandOrControl+Shift+Space', togglePause],
    ['CommandOrControl+Shift+U', () => { setSubtitlePreferences({ locked: false }); getOverlayWindow()?.show(); }],
  ];
  for (const [shortcut, callback] of shortcuts) {
    try { if (!globalShortcut.register(shortcut, callback)) translationSession.reportIssue(`快捷键 ${shortcut} 已被占用，可使用主窗口或托盘操作`); }
    catch { translationSession.reportIssue(`快捷键 ${shortcut} 无法注册，可使用主窗口或托盘操作`); }
  }
});

app.on('activate', showMainWindow);
app.on('window-all-closed', () => { if (!quitting) app.quit(); });
app.on('before-quit', event => {
  if (quitting) return;
  event.preventDefault();
  if (finishingQuit) return;
  finishingQuit = true;
  // Main renderer remains alive while it flushes AudioWorklet audio and the backend drains.
  void translationSession.stop().then(async snapshot => {
    if (translationSession.hasUnsavedTranscript()) {
      showMainWindow();
      const result = await dialog.showMessageBox(mainWindow!, {
        type: 'warning', title: '部分字幕的保存状态尚未确认',
        message: '可以返回工作台导出当前文本，或仍然退出。',
        detail: snapshot.error ?? '请检查翻译记录中的保存状态', buttons: ['返回工作台', '仍然退出'], defaultId: 0, cancelId: 0,
      });
      if (result.response === 0) { finishingQuit = false; return; }
    }
    quitting = true;
    globalShortcut.unregisterAll();
    destroyOverlayWindow();
    closeQuickWindow();
    destroyTray();
    app.quit();
  }).catch(error => {
    finishingQuit = false;
    showMainWindow();
    translationSession.reportIssue(error instanceof Error ? error.message : '结束会话失败，请检查翻译记录');
  });
});
app.on('will-quit', () => globalShortcut.unregisterAll());
const removeDevelopmentShutdown = installDevelopmentShutdown(app);
app.on('will-quit', removeDevelopmentShutdown);

}
