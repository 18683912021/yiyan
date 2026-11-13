import { contextBridge, ipcRenderer } from 'electron';
import type { SubtitlePreferences, TranslationSnapshot } from './translation/contracts.js';

// The subtitle window gets no token storage, filesystem, microphone or session controls.
contextBridge.exposeInMainWorld('electronAPI', {
  clipboard: { writeText: (text: string) => ipcRenderer.invoke('clipboard:write', text) },
  translation: {
    getSnapshot: () => ipcRenderer.invoke('translation:get-snapshot'),
    onSnapshot: (callback: (snapshot: TranslationSnapshot) => void) => {
      const listener = (_event: unknown, snapshot: TranslationSnapshot) => callback(snapshot);
      ipcRenderer.on('translation:snapshot', listener);
      return () => ipcRenderer.removeListener('translation:snapshot', listener);
    },
  },
  window: {
    closeOverlay: () => ipcRenderer.invoke('subtitle:close'),
    fitSubtitleContent: (height: number) => ipcRenderer.invoke('subtitle:fit-content', height),
    getSubtitlePreferences: () => ipcRenderer.invoke('subtitle:get-preferences'),
    updateSubtitlePreferences: (preferences: Partial<SubtitlePreferences>) => ipcRenderer.invoke('subtitle:update-preferences', preferences),
    onSubtitlePreferences: (callback: (preferences: SubtitlePreferences) => void) => {
      const listener = (_event: unknown, preferences: SubtitlePreferences) => callback(preferences);
      ipcRenderer.on('subtitle:preferences', listener);
      return () => ipcRenderer.removeListener('subtitle:preferences', listener);
    },
  },
});
