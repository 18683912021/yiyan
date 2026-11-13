import { useCallback, useEffect, useState } from 'react';
import { storage } from '../../platform/storage';
import { DEFAULT_LOCAL_PREFERENCES, type LocalPreferences } from './types';
const KEY = 'translation-local-preferences';
const CHANGED = 'translation-preferences-changed';
let pendingWrite: Promise<unknown> = Promise.resolve();
export async function readLocalPreferences(): Promise<LocalPreferences> {
  try {
    const raw = JSON.parse(await storage.get(KEY) || '{}');
    if (!raw || typeof raw !== 'object') return { ...DEFAULT_LOCAL_PREFERENCES };
    return { micDeviceId: typeof raw.micDeviceId === 'string' ? raw.micDeviceId : '', systemDeviceId: typeof raw.systemDeviceId === 'string' ? raw.systemDeviceId : '', fontSize: typeof raw.fontSize === 'number' && Number.isFinite(raw.fontSize) ? Math.min(23, Math.max(13, raw.fontSize)) : DEFAULT_LOCAL_PREFERENCES.fontSize, opacity: typeof raw.opacity === 'number' && Number.isFinite(raw.opacity) ? Math.min(1, Math.max(.35, raw.opacity)) : DEFAULT_LOCAL_PREFERENCES.opacity, translationOnly: raw.translationOnly === true };
  }
  catch { return { ...DEFAULT_LOCAL_PREFERENCES }; }
}
export function useLocalPreferences() {
  const [preferences, setPreferences] = useState<LocalPreferences>(DEFAULT_LOCAL_PREFERENCES);
  useEffect(() => {
    let disposed = false;
    const read = () => { void readLocalPreferences().then(p => { if (!disposed) setPreferences(p); }); };
    read(); window.addEventListener(CHANGED, read);
    return () => { disposed = true; window.removeEventListener(CHANGED, read); };
  }, []);
  const update = useCallback(async (patch: Partial<LocalPreferences>) => {
    const write = pendingWrite.then(async () => {
      const next = { ...await readLocalPreferences(), ...patch };
      await storage.set(KEY, JSON.stringify(next)); setPreferences(next); window.dispatchEvent(new Event(CHANGED));
      return next;
    });
    pendingWrite = write.catch(() => {});
    return write;
  }, []);
  return { preferences, update };
}
