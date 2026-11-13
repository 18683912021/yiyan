/// <reference types="vite/client" />
import type { SubtitlePreferences, SubtitleFitResult, TranslationAPI } from '../../electron/translation/contracts';

interface ElectronAPI {
  clipboard?: { writeText(text: string): Promise<void> };
  translation: TranslationAPI;
  fileConvert: {
    saveFile(data: Uint8Array, defaultName: string): Promise<string | null>;
  };
  window: {
    quit?(): Promise<{ ok: boolean }>;
    runInBackground?(): Promise<void>;
    captureScreens?(): Promise<{ id: string; name: string; dataUrl: string }[]>;
    openQuick?(): Promise<void>;
    openOverlay(): Promise<void>;
    closeOverlay(): Promise<void>;
    toggleOverlay(): Promise<void>;
    setAlwaysOnTop(on: boolean): Promise<void>;
    openExternal(url: string): Promise<{ ok: boolean; error?: string }>;
    getSubtitlePreferences(): Promise<SubtitlePreferences>;
    updateSubtitlePreferences(preferences: Partial<SubtitlePreferences>): Promise<SubtitlePreferences>;
    onSubtitlePreferences(callback: (preferences: SubtitlePreferences) => void): () => void;
    fitSubtitleContent?(height: number): Promise<SubtitleFitResult>;
  };
  storage: {
    get(key: string): Promise<string | null>;
    set(key: string, value: string): Promise<void>;
    remove(key: string): Promise<void>;
  };
}

declare global {
  interface Window {
    quickAPI?: { showMain(): Promise<void> };
    electronAPI?: ElectronAPI;
  }
}

export {};
