import { contextBridge, ipcRenderer } from 'electron';
// Quick translation has read-only account access and no audio/session controls.
contextBridge.exposeInMainWorld('electronAPI', { clipboard: { writeText: (text: string) => ipcRenderer.invoke('clipboard:write', text) }, storage: { get: (key: string) => ipcRenderer.invoke('quick:storage', key) } });
contextBridge.exposeInMainWorld('quickAPI', { showMain: () => ipcRenderer.invoke('quick:show-main') });
