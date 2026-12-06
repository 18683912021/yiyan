export type Language = 'zh' | 'en' | 'ja' | 'ko' | 'fr' | 'de' | 'es';
export const languages: Record<string, string> = {
  auto: '自动识别',
  zh: '中文',
  en: '英语',
  ja: '日语',
  ko: '韩语',
  fr: '法语',
  de: '德语',
  es: '西班牙语',
};
export interface Segment {
  session_id: string;
  segment_id: string;
  start_ms: number;
  end_ms: number | null;
  segment_seq: number;
  source: string;
  source_text: string;
  translation_text: string;
  preview_text?: string;
  source_language: string;
  target_language: string;
  source_revision: number;
  translation_revision: number;
  request_id: string | null;
  asr_state: string;
  translation_state: string;
  can_retry?: boolean;
}
export function subtitleTranslation(segment: Segment): string {
  const {translation_text, preview_text, translation_state} = segment;
  if (
    preview_text &&
    (translation_state === 'pending' || translation_state === 'streaming') &&
    preview_text.length > translation_text.length
  ) return preview_text;
  return translation_text;
}
export interface Session {
  session_id: string;
  title: string;
  created_at: string;
  status: string;
  duration_ms: number;
  segment_count: number;
  tracks: {source: string; source_language: string; target_language: string}[];
}
export const operations: Record<string, string> = {
  translate: '翻译',
  natural: '自然表达',
  formal: '正式表达',
  concise: '简洁表达',
  explain: '词句解释',
  summary: '内容摘要',
  terms: '提取术语',
};
export const sessionStatus: Record<string, string> = {
  preparing: '准备中',
  live: '翻译中',
  paused: '已暂停',
  completed: '已完成',
  partial: '部分完成',
  interrupted: '已中断',
  failed: '未完成',
  draining: '整理中',
};
