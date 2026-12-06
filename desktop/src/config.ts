/**
 * 应用配置
 *
 * 开发模式 (localhost:5173)：Vite 代理 /api → 后端，API_BASE 用空串
 * 生产模式 (Electron file://)：直连后端
 */
const configuredBase = import.meta.env.VITE_API_BASE_URL || (import.meta.env.VITE_API_HOST ? `http://${import.meta.env.VITE_API_HOST}:8010` : 'http://127.0.0.1:8010');
const serverBase = configuredBase.replace(/\/(?:api\/?)?$/, '');
export const API_HOST: string = new URL(serverBase).hostname;
export const MAIN_STREAM_URL = `${serverBase.replace(/^http/, 'ws')}/api/ws/translation/stream`;
export const API_BASE: string = import.meta.env.DEV ? '' : serverBase;
export const STREAM_URL = MAIN_STREAM_URL;

// ── 共享设置 ──
export type AppLanguage = 'zh' | 'en';

let _language: AppLanguage = 'zh';
const _langListeners: Array<(lang: AppLanguage) => void> = [];

export function getLanguage(): AppLanguage {
  return _language;
}

export function setLanguage(lang: AppLanguage): void {
  if (_language === lang) { return; }
  _language = lang;
  _langListeners.forEach(fn => fn(lang));
}

export function onLanguageChange(fn: (lang: AppLanguage) => void): () => void {
  _langListeners.push(fn);
  return () => {
    const idx = _langListeners.indexOf(fn);
    if (idx !== -1) { _langListeners.splice(idx, 1); }
  };
}

// ── 编程语言赛道 ──
export type ProgLang = 'JavaScript' | 'Java' | 'Python' | 'C#' | 'C++' | 'Go';

let _progLang: ProgLang = 'JavaScript';

export function getProgLang(): ProgLang {
  return _progLang;
}

export function setProgLang(lang: ProgLang): void {
  _progLang = lang;
}
