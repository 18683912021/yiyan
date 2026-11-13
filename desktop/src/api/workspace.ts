import { api, type RequestOptions } from './client';
import type { TranslationSegment, Language } from '../features/translation/types';
export type TextOperation = 'translate' | 'natural' | 'formal' | 'concise' | 'explain' | 'summary' | 'terms';
export interface TextRecord {
  id: string; title: string; operation: TextOperation; source_text: string; output_text: string;
  source_language: string; target_language: Language; created_at: string;
  details: { subtitle_format?: 'srt' | 'vtt'; session_id?: string; sources?: TranslationSegment[]; terms?: { source_term: string; target_term: string; note: string }[] };
}
export interface Phrase { id: string; source_text: string; translation_text: string; source_language: string; target_language: Language; note: string; session_id?: string; segment_id?: string; created_at: string; }
export const operationLabels: Record<TextOperation, string> = { translate: '翻译', natural: '自然表达', formal: '正式表达', concise: '简洁表达', explain: '词句解释', summary: '会话摘要', terms: '提取术语' };
export const workspaceApi = {
  run: (body: Record<string, unknown>, callback: (event: Record<string, unknown>) => void, signal: AbortSignal) => api.stream('/api/workspace/run', body, callback, signal),
  records: (q = '', offset = 0, options: RequestOptions = {}) => api.get<{ items: TextRecord[]; has_more: boolean }>(`/api/workspace/records?${new URLSearchParams({ q, offset: String(offset) })}`, true, options),
  deleteRecord: (id: string) => api.del(`/api/workspace/records/${id}`, true),
  phrases: (q = '', offset = 0, options: RequestOptions = {}) => api.get<{ items: Phrase[]; has_more: boolean }>(`/api/workspace/phrases?${new URLSearchParams({ q, offset: String(offset) })}`, true, options),
  savePhrase: (body: Omit<Phrase, 'id' | 'created_at'>) => api.post<Phrase>('/api/workspace/phrases', { ...body }, true),
  note: (id: string, note: string) => api.patch<Phrase>(`/api/workspace/phrases/${id}`, { note }, true),
  removePhrase: (id: string) => api.del(`/api/workspace/phrases/${id}`, true),
  revise: (id: string, body: { source_text: string; translation_text: string; source_revision: number }) => api.patch<TranslationSegment>(`/api/workspace/segments/${id}`, body, true),
  revisions: (id: string) => api.get<{ items: { source_text: string; translation_text: string; created_at: string }[] }>(`/api/workspace/segments/${id}/revisions`, true),
};
