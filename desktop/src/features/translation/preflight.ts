import { ApiError } from '../../api/client';
import type { TranslationPreflight } from '../../api/translation';
export const CANCEL_TRANSLATION_PREPARATION_EVENT = 'translation:cancel-preparation';
export function requireReady(report: TranslationPreflight): TranslationPreflight {
  if (report.ready && report.asr.configured && report.asr.reachable && report.translation.configured && report.translation.reachable) return report;
  const failed = [['语音识别', report.asr], ['文本翻译', report.translation]] as const;
  const messages = failed.filter(([, check]) => !check.configured || !check.reachable).map(([name, check]) => `${name}：${check.message || '服务尚未就绪'}`);
  throw new ApiError(503, messages.join('；') || '翻译服务未通过检查，请稍后重试', 'TRANSLATION_NOT_READY');
}
function notAborted(signal?: AbortSignal) { if (signal?.aborted) throw new ApiError(0, '准备已取消', 'REQUEST_CANCELLED'); }
/** Service access must succeed before allocating a session or requesting any recording permission. */
export async function startTranslationFlow<Session, Result>(steps: {
  preflight: () => Promise<TranslationPreflight>; create: () => Promise<Session>;
  start: (session: Session) => Promise<Result>; cleanup: (session: Session) => Promise<void>;
}, signal?: AbortSignal): Promise<Result> {
  notAborted(signal); requireReady(await steps.preflight()); notAborted(signal);
  const session = await steps.create();
  try { notAborted(signal); return await steps.start(session); }
  catch (error) { try { await steps.cleanup(session); } catch { /* Original failure remains actionable; history can retain an undeleted draft. */ } throw error; }
}
