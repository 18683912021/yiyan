import type { TranslationTrack as Track, Language } from '../../../electron/translation/contracts';
export type { Language, AudioSource as Source, TranslationTrack as Track, SessionStatus, TranslationSegment, TranslationSession } from '../../../electron/translation/contracts';
export interface GlossaryEntry { id: string; source_language: Language; target_language: Language; source_term: string; target_term: string; note: string; }
export interface Glossary { id: string; name: string; version: number; entries: GlossaryEntry[]; }
export interface TranslationPreferences { tracks: Track[]; glossary_id?: string | null; }
export interface LocalPreferences { micDeviceId: string; systemDeviceId: string; fontSize: number; opacity: number; translationOnly: boolean; }
export const DEFAULT_TRACKS: Track[] = [{ source: 'system', source_language: 'en', target_language: 'zh' }];
export const DEFAULT_LOCAL_PREFERENCES: LocalPreferences = { micDeviceId: '', systemDeviceId: '', fontSize: 18, opacity: .88, translationOnly: false };
export const activeStatuses = new Set<string>(['preparing', 'live', 'pausing', 'paused', 'resuming', 'draining', 'reconnecting']);
