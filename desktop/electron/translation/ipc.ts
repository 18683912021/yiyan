import { BrowserWindow, ipcMain, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron';
import { mainWindow } from '../main.js';
import { getOverlayWindow, setSubtitlePreferences, getSubtitlePreferences, destroyOverlayWindow, fitSubtitleContent } from '../windows/overlay-window.js';
import { translationSession } from './session-manager.js';
import { captureCapabilities } from './capture-capabilities.js';
import { subtitleContext } from './subtitle-projection.js';
import { closeQuickWindow } from '../windows/quick-window.js';
import type { CaptureFailure, CaptureFrame, CaptureReady, SubtitlePreferences, TranslationSnapshot, TranslationStartOptions } from './contracts.js';

function isWindow(event: IpcMainEvent | IpcMainInvokeEvent, window: BrowserWindow | null): boolean {
  return !!window && !window.isDestroyed() && event.sender === window.webContents && event.senderFrame === window.webContents.mainFrame;
}

export function assertMainSender(event: IpcMainEvent | IpcMainInvokeEvent): void {
  if (!isWindow(event, mainWindow)) throw new Error('该窗口无权执行此操作');
}

function assertSubtitleSender(event: IpcMainEvent | IpcMainInvokeEvent): void {
  if (!isWindow(event, mainWindow) && !isWindow(event, getOverlayWindow())) throw new Error('未授权的窗口');
}

function subtitleSnapshot(snapshot: TranslationSnapshot): TranslationSnapshot {
  return { ...snapshot, segments: subtitleContext(snapshot.segments) };
}

let registered = false;
export function registerTranslationIpc(): void {
  if (registered) return;
  registered = true;
  const privileged = <T>(channel: string, handler: (argument: T) => unknown) => ipcMain.handle(channel, (event, argument: T) => { assertMainSender(event); return handler(argument); });
  privileged<TranslationStartOptions>('translation:start', options => translationSession.start(options));
  privileged('translation:cancel-start', () => translationSession.cancelStart());
  privileged<string>('translation:refresh-auth', token => translationSession.refreshAuth(token));
  privileged('translation:pause', () => translationSession.pause());
  privileged('translation:resume', () => translationSession.resume());
  privileged('translation:stop', () => translationSession.stop());
  privileged<{ discardUnsaved?: boolean } | undefined>('translation:logout', async options => { await translationSession.logout({ discardUnsaved: options?.discardUnsaved === true }); destroyOverlayWindow(); closeQuickWindow(); });
  privileged('translation:capture-host-ready', () => translationSession.captureHostReady());
  privileged('translation:capture-capabilities', () => captureCapabilities());
  privileged<CaptureReady>('translation:capture-ready', result => {
    if (!result || typeof result.command_id !== 'string' || typeof result.ok !== 'boolean') throw new Error('采集确认格式无效');
    translationSession.captureReady(result);
  });
  privileged<CaptureFailure>('translation:capture-failed', failure => {
    if (!failure || !['mic', 'system'].includes(failure.source) || typeof failure.error !== 'string' || !Number.isInteger(failure.epoch)) throw new Error('采集错误格式无效');
    translationSession.captureFailed(failure);
  });
  ipcMain.on('translation:frame', (event, frame: CaptureFrame) => {
    try { assertMainSender(event); if (frame && typeof frame === 'object') translationSession.pushFrame(frame); } catch { /* Reject untrusted frames without crashing Electron. */ }
  });
  ipcMain.handle('translation:get-snapshot', event => {
    assertSubtitleSender(event);
    const snapshot = translationSession.getSnapshot();
    return isWindow(event, mainWindow) ? snapshot : subtitleSnapshot(snapshot);
  });
  ipcMain.handle('subtitle:get-preferences', event => { assertSubtitleSender(event); return getSubtitlePreferences(); });
  ipcMain.handle('subtitle:update-preferences', (event, preferences: Partial<SubtitlePreferences>) => { assertSubtitleSender(event); return setSubtitlePreferences(preferences); });
  ipcMain.handle('subtitle:close', event => { assertSubtitleSender(event); destroyOverlayWindow(); });
  ipcMain.handle('subtitle:fit-content', (event, height: number) => {
    if (!isWindow(event, getOverlayWindow())) throw new Error('仅字幕窗口可以调整内容高度');
    return fitSubtitleContent(height);
  });
  translationSession.on('snapshot', (snapshot: TranslationSnapshot) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('translation:snapshot', snapshot);
    const overlay = getOverlayWindow();
    if (overlay) overlay.webContents.send('translation:snapshot', subtitleSnapshot(snapshot));
  });
  translationSession.on('capture-command', command => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('translation:capture-command', command);
    else translationSession.captureReady({ command_id: command.command_id, ok: false, error: '主窗口采集宿主已关闭' });
  });
}
