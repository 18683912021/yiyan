/**
 * Preload script —— contextBridge 暴露 IPC API 给渲染进程
 */
import { contextBridge, ipcRenderer } from 'electron';
import type { CaptureCommand, CaptureFailure, CaptureFrame, CaptureReady, SubtitlePreferences, TranslationSnapshot, TranslationStartOptions } from './translation/contracts.js';

contextBridge.exposeInMainWorld('electronAPI', {
  clipboard: { writeText: (text: string) => ipcRenderer.invoke('clipboard:write', text) },
  translation: {
    start: (options: TranslationStartOptions) => ipcRenderer.invoke('translation:start', options),
    cancelStart: () => ipcRenderer.invoke('translation:cancel-start'),
    pause: () => ipcRenderer.invoke('translation:pause'),
    refreshAuth: (token: string) => ipcRenderer.invoke('translation:refresh-auth', token),
    resume: () => ipcRenderer.invoke('translation:resume'),
    stop: () => ipcRenderer.invoke('translation:stop'),
    logout: (options?: { discardUnsaved?: boolean }) => ipcRenderer.invoke('translation:logout', options),
    getSnapshot: () => ipcRenderer.invoke('translation:get-snapshot'),
    onSnapshot: (callback: (snapshot: TranslationSnapshot) => void) => {
      const listener = (_event: unknown, snapshot: TranslationSnapshot) => callback(snapshot);
      ipcRenderer.on('translation:snapshot', listener);
      return () => ipcRenderer.removeListener('translation:snapshot', listener);
    },
    onCaptureCommand: (callback: (command: CaptureCommand) => void) => {
      const listener = (_event: unknown, command: CaptureCommand) => callback(command);
      ipcRenderer.on('translation:capture-command', listener);
      return () => ipcRenderer.removeListener('translation:capture-command', listener);
    },
    captureReady: (result: CaptureReady) => ipcRenderer.invoke('translation:capture-ready', result),
    captureHostReady: () => ipcRenderer.invoke('translation:capture-host-ready'),
    getCaptureCapabilities: () => ipcRenderer.invoke('translation:capture-capabilities'),
    captureFailed: (failure: CaptureFailure) => ipcRenderer.invoke('translation:capture-failed', failure),
    sendFrame: (frame: CaptureFrame) => ipcRenderer.send('translation:frame', frame),
  },
  // Native save dialog for text and subtitle exports.
  fileConvert: {
    saveFile: (data: Uint8Array, defaultName: string) => ipcRenderer.invoke('file:save', data, defaultName),
  },

  // 窗口管理
  window: {
    quit: () => ipcRenderer.invoke('window:quit'),
    runInBackground: () => ipcRenderer.invoke('window:run-in-background'),
    captureScreens: () => ipcRenderer.invoke('window:capture-screens'),
    openQuick: () => ipcRenderer.invoke('window:open-quick'),
    getSubtitlePreferences: () => ipcRenderer.invoke('subtitle:get-preferences'),
    updateSubtitlePreferences: (preferences: Partial<SubtitlePreferences>) => ipcRenderer.invoke('subtitle:update-preferences', preferences),
    onSubtitlePreferences: (callback: (preferences: SubtitlePreferences) => void) => {
      const listener = (_event: unknown, preferences: SubtitlePreferences) => callback(preferences);
      ipcRenderer.on('subtitle:preferences', listener);
      return () => ipcRenderer.removeListener('subtitle:preferences', listener);
    },
    openOverlay: () => ipcRenderer.invoke('window:open-overlay'),
    closeOverlay: () => ipcRenderer.invoke('window:close-overlay'),
    toggleOverlay: () => ipcRenderer.invoke('window:toggle-overlay'),
    setAlwaysOnTop: (on: boolean) => ipcRenderer.invoke('window:set-always-on-top', on),
    toggleContentProtection: () => ipcRenderer.invoke('window:toggle-content-protection'),
    getContentProtection: () => ipcRenderer.invoke('window:get-content-protection'),
    openExternal: (url: string) => ipcRenderer.invoke('window:open-external', url),
  },

  // 存储（IPC → 主进程文件系统）
  storage: {
    get: (key: string) => ipcRenderer.invoke('storage:get', key),
    set: (key: string, value: string) => ipcRenderer.invoke('storage:set', key, value),
    remove: (key: string) => ipcRenderer.invoke('storage:remove', key),
  },
});
