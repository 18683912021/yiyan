import { api } from './client';
import type { TranslationSession, TranslationSegment, TranslationPreferences, Track, Source, Glossary, GlossaryEntry } from '../features/translation/types';
export interface ProviderCheck { configured: boolean; reachable: boolean; message: string; code?: string; }
export interface TranslationPreflight { ready: boolean; asr: ProviderCheck; translation: ProviderCheck; checked_at: string; }
export interface Page<T> { items: T[]; next_cursor: string | null; }
const base = '/api/translation/sessions';
export const translationApi = {
  capabilities: () => api.get<{ languages: string[]; configured?: { asr: boolean; translation: boolean }; [key: string]: unknown }>('/api/translation/capabilities', true),
  preflight: (force = false, signal?: AbortSignal) => api.post<TranslationPreflight>(`/api/translation/preflight${force ? '?force=true' : ''}`, {}, true, { timeoutMs: 30_000, signal }),
  create: (body: { title: string; tracks: Track[]; glossary_id?: string | null; client_request_id: string }) => api.post<TranslationSession>(base, body, true),
  list: (filters: Record<string, string> = {}) => api.get<Page<TranslationSession>>(`${base}?${new URLSearchParams(filters)}`, true),
  get: (id: string) => api.get<TranslationSession>(`${base}/${encodeURIComponent(id)}`, true),
  segments: (id: string, cursor?: string, query = '', signal?: AbortSignal) => api.get<Page<TranslationSegment>>(`${base}/${encodeURIComponent(id)}/segments?${new URLSearchParams({ ...(cursor ? { cursor } : {}), ...(query.trim() ? { q: query.trim() } : {}), limit: '100' })}`, true, { signal }),
  rename: (id: string, title: string) => api.patch<TranslationSession>(`${base}/${encodeURIComponent(id)}`, { title }, true),
  delete: (id: string) => api.del(`${base}/${encodeURIComponent(id)}`, true),
  retry: (id: string, segmentId: string) => api.post<{ segment_id: string; translation_revision: number; status: string }>(`${base}/${encodeURIComponent(id)}/segments/${encodeURIComponent(segmentId)}/retry`, {}, true),
  preferences: () => api.get<TranslationPreferences>('/api/translation/preferences', true),
  updatePreferences: (data: TranslationPreferences, signal?: AbortSignal) => api.patch<TranslationPreferences>('/api/translation/preferences', { ...data }, true, { signal }),
};
export const glossaryApi = {
  list: () => api.get<{ items: Glossary[] }>('/api/glossaries', true),
  create: (name: string) => api.post<Glossary>('/api/glossaries', { name }, true),
  rename: (id: string, name: string) => api.patch<Glossary>(`/api/glossaries/${encodeURIComponent(id)}`, { name }, true),
  delete: (id: string) => api.del(`/api/glossaries/${encodeURIComponent(id)}`, true),
  addEntry: (id: string, body: Omit<GlossaryEntry, 'id'>) => api.post<Glossary>(`/api/glossaries/${encodeURIComponent(id)}/entries`, body, true),
  updateEntry: (id: string, entryId: string, body: Omit<GlossaryEntry, 'id'>) => api.patch<Glossary>(`/api/glossaries/${encodeURIComponent(id)}/entries/${encodeURIComponent(entryId)}`, body, true),
  deleteEntry: (id: string, entryId: string) => api.del(`/api/glossaries/${encodeURIComponent(id)}/entries/${encodeURIComponent(entryId)}`, true),
};
export async function exportSession(id: string, title: string, format: 'txt' | 'srt', source: Source, content: 'source' | 'target' | 'bilingual') {
  const bytes = await api.bytes(`${base}/${encodeURIComponent(id)}/export?${new URLSearchParams({ format, source, content })}`, true, { timeoutMs: 30_000 });
  const name = `${title.replace(/[\\/:*?"<>|]/g, '_') || '翻译记录'}.${format}`;
  if (window.electronAPI?.fileConvert?.saveFile) return window.electronAPI.fileConvert.saveFile(bytes, name);
  const url = URL.createObjectURL(new Blob([bytes]));
  const a = document.createElement('a'); a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return name;
}
