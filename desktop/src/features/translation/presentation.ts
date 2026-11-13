import { LANGUAGES } from './languages';
export const languageName = (lang: string) => lang === 'auto' ? '自动检测' : LANGUAGES.find(item => item.code === lang)?.label || lang;
export const sourceName = (source: string) => source === 'mic' ? '麦克风' : '系统音频';
export function timeLabel(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
}
export function dateLabel(timestamp: string | number | null | undefined) {
  if (!timestamp) return '—';
  const d = new Date(typeof timestamp === 'number' && timestamp < 1e12 ? timestamp * 1000 : timestamp);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}
export const errorMessage = (error: unknown) => error instanceof Error ? error.message : '操作失败，请重试';
export const stateLabels: Record<string, string> = {
  idle: '未开始', preparing: '正在准备', pausing: '正在暂停', resuming: '正在恢复', live: '实时翻译中', paused: '已暂停', draining: '正在收尾',
  completed: '已完成', partial: '部分完成', failed: '出现错误', interrupted: '已中断', reconnecting: '正在重新连接',
};
export const connectionLabels: Record<string, string> = { closed: '未连接', connecting: '连接中', ready: '已连接', reconnecting: '重新连接中' };
const errorLabels: Record<string, string> = {
  ASR_INCOMPLETE: '语音识别未定稿，无法重试翻译',
  TRANSLATION_NOT_CONFIGURED: '翻译服务尚未配置，请检查服务端设置',
  TRANSLATION_RATE_LIMITED: '翻译服务繁忙，请稍后重试',
  TRANSLATION_PROVIDER_ERROR: '翻译服务返回异常',
  TRANSLATION_INVALID_STREAM: '翻译数据格式异常',
  TRANSLATION_OUTPUT_LIMIT: '译文超出长度限制',
  TRANSLATION_TRUNCATED: '译文被截断，尚未完成',
  TRANSLATION_REJECTED: '翻译服务未能处理此段内容',
  TRANSLATION_INCOMPLETE: '翻译连接提前结束，结果不完整',
  TRANSLATION_TIMEOUT: '翻译请求超时',
  TRANSLATION_NETWORK_ERROR: '翻译服务连接失败',
  TRANSLATION_BACKPRESSURE: '翻译队列已满，请稍后重试',
  TRANSLATION_DRAIN_TIMEOUT: '结束时译文未及时完成',
  TRANSLATION_INTERRUPTED: '翻译任务已中断',
  TRANSLATION_FAILED: '翻译失败，原文已保留',
  PERSISTENCE_FAILED: '保存失败，请检查记录后重试',
  SERVER_RESTARTED: '服务已重启，此段需要重试',
};
export function segmentErrorLabel(code?: string | null) { return code ? errorLabels[code] || '此段翻译未完成，请查看连接状态' : '翻译失败，原文已保留'; }
export function canRetrySegment(segment: { asr_state: string; translation_state: string; can_retry?: boolean }) {
  return segment.asr_state === 'final' && segment.translation_state === 'error' && segment.can_retry === true;
}
