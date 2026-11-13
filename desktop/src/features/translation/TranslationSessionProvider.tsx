import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { TranslationSnapshot } from '../../../electron/translation/contracts';
import { ApiError } from '../../api/client';
import { CANCEL_TRANSLATION_PREPARATION_EVENT, startTranslationFlow } from './preflight';
import { translationApi } from '../../api/translation';
import { getToken } from '../../utils/token';
import { MAIN_STREAM_URL } from '../../config';
import { readLocalPreferences } from './local-preferences';
import { errorMessage } from './presentation';
import type { Track } from './types';
import CaptureHost from './CaptureHost';
const initial: TranslationSnapshot = { version: 0, session: null, session_id: null, status: 'idle', connection: 'closed', segments: [], last_event_seq: 0, connection_epoch: 0, levels: { mic: 0, system: 0 }, error: null, dropped_frames: 0, gaps: [], platform: '', elapsed_ms: 0, pending_count: 0 };
interface SessionContextValue {
  snapshot: TranslationSnapshot; busy: boolean; preflighting: boolean; commandError: string | null; desktopAvailable: boolean;
  start: (title: string, tracks: Track[], glossaryId?: string) => Promise<void>;
  pause: () => Promise<void>; resume: () => Promise<void>; stop: () => Promise<void>; cancelStart: () => Promise<void>; clearError: () => void;
}
const Context = createContext<SessionContextValue | null>(null);
export function TranslationSessionProvider({ children }: { children: ReactNode }) {
  const [snapshot, setSnapshot] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [preflighting, setPreflighting] = useState(false);
  const preflightAbort = useRef<AbortController | null>(null);
  const commandInFlight = useRef(false);
  const commandGeneration = useRef(0);
  const [commandError, setCommandError] = useState<string | null>(null);
  const desktop = window.electronAPI?.translation;
  useEffect(() => () => { commandGeneration.current++; preflightAbort.current?.abort(); }, []);
  useEffect(() => {
    const cancel = () => preflightAbort.current?.abort();
    window.addEventListener(CANCEL_TRANSLATION_PREPARATION_EVENT, cancel);
    return () => window.removeEventListener(CANCEL_TRANSLATION_PREPARATION_EVENT, cancel);
  }, []);
  const accept = useCallback((next: TranslationSnapshot) => setSnapshot(old => next.version >= old.version ? next : old), []);
  useEffect(() => {
    if (!desktop) return;
    let disposed = false;
    const unsubscribe = desktop.onSnapshot(accept);
    desktop.getSnapshot().then(s => { if (!disposed) accept(s); }).catch(e => setCommandError(errorMessage(e)));
    return () => { disposed = true; unsubscribe(); };
  }, [desktop, accept]);
  const command = useCallback(async (fn: () => Promise<TranslationSnapshot>) => {
    if (commandInFlight.current) throw new Error('上一项操作尚未完成，请稍候');
    const generation = ++commandGeneration.current;
    commandInFlight.current = true; setBusy(true); setCommandError(null);
    try { accept(await fn()); }
    catch (e) { if (generation === commandGeneration.current && !errorMessage(e).includes('准备已取消') && !(e instanceof ApiError && e.code === 'REQUEST_CANCELLED')) { setCommandError(errorMessage(e)); throw e; } }
    finally { if (generation === commandGeneration.current) { commandInFlight.current = false; setBusy(false); } }
  }, [accept]);
  const start = useCallback(async (title: string, tracks: Track[], glossaryId?: string) => {
    if (!desktop) { setCommandError('实时音频需要在桌面应用中运行。历史和术语管理仍可使用。'); return; }
    await command(async () => {
      const controller = new AbortController(); preflightAbort.current = controller; setPreflighting(true);
      try {
        const token = await getToken(); if (!token) throw new Error('请先登录');
        const prefs = await readLocalPreferences();
        let sentToDesktop = false;
        return await startTranslationFlow({
          preflight: () => translationApi.preflight(false, controller.signal),
          create: async () => { await translationApi.updatePreferences({ tracks, glossary_id: glossaryId || null }, controller.signal); if (controller.signal.aborted) throw new ApiError(0, '准备已取消', 'REQUEST_CANCELLED'); setPreflighting(false); return translationApi.create({ title: title.trim() || `翻译会话 ${new Date().toLocaleDateString('zh-CN')}`, tracks, glossary_id: glossaryId || null, client_request_id: crypto.randomUUID() }); },
          start: session => { sentToDesktop = true; return desktop.start({ session_id: session.session_id, tracks, token, stream_url: MAIN_STREAM_URL, mic_device_id: prefs.micDeviceId, system_device_id: prefs.systemDeviceId }); },
          cleanup: async session => {
            const failed = await desktop.getSnapshot();
            if (!sentToDesktop || failed.session_id !== session.session_id || (failed.session_id === session.session_id && !failed.session && failed.segments.length === 0)) await translationApi.delete(session.session_id);
          },
        }, controller.signal);
      } finally { if (preflightAbort.current === controller) { preflightAbort.current = null; setPreflighting(false); } }
    });
  }, [desktop, command]);
  const value = useMemo<SessionContextValue>(() => ({
    snapshot, busy, preflighting, commandError, desktopAvailable: !!desktop, start, clearError: () => setCommandError(null),
    pause: () => command(() => { if (!desktop) throw new Error('请使用桌面应用'); return desktop.pause(); }),
    resume: () => command(() => { if (!desktop) throw new Error('请使用桌面应用'); return desktop.resume(); }),
    stop: () => command(() => { if (!desktop) throw new Error('请使用桌面应用'); return desktop.stop(); }),
    cancelStart: async () => {
      if (!desktop) return;
      commandGeneration.current++; preflightAbort.current?.abort(); setPreflighting(false);
      try { accept(await desktop.cancelStart()); setCommandError(null); }
      catch (e) { setCommandError(errorMessage(e)); throw e; }
      finally { commandInFlight.current = false; setBusy(false); }
    },
  }), [snapshot, busy, preflighting, commandError, desktop, start, command]);
  return <Context.Provider value={value}><CaptureHost />{children}</Context.Provider>;
}
export function useTranslationSession() {
  const value = useContext(Context); if (!value) throw new Error('TranslationSessionProvider is required'); return value;
}
