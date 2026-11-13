/**
 * AgreementScreen —— 服务协议 / 隐私政策
 */
import { useEffect, useRef } from 'react';
import { FileText } from 'lucide-react';

const SERVICE_AGREEMENT = `AI 实时翻译助手 · 使用说明

一、服务内容
本应用提供麦克风及系统音频实时识别、多语言文字翻译、双语字幕、图片识别、音视频与字幕文件翻译、内容整理、收藏与个人术语管理。

二、翻译结果
识别与翻译由服务端配置的第三方模型处理。请结合原文判断译文；数字、专名和专业表达可能需要核对。

三、音频使用
请在有权处理相关内容的场景中开启采集。暂停和结束会停止采集新音频，已发送的语句会继续收尾。

四、记录管理
会话定稿文本保存到服务端，可在翻译记录中查看、导出和删除。术语表修改用于新会话，已有会话使用创建时的词表快照。`;

const PRIVACY_POLICY = `AI 实时翻译助手 · 数据处理说明

一、账号
邮箱用于登录和账号识别，登录令牌保存在本机应用存储中。

二、音频和文本
开始翻译后，所选音源的音频经服务端发送到语音识别供应商，识别文本及相关术语发送到翻译供应商。翻译链路默认保存定稿文本和会话状态，不持久保存实时录音。图片只有在点击识别后才上传所选区域，服务端不保存原图。音视频文件会临时存放用于转码，完成、失败或取消后清理；服务异常重启时会清理遗留文件。识别文字和任务结果保存在账号记录中，可主动删除。

三、供应商
当前版本默认使用腾讯云语音识别；管理员可配置回退到火山引擎。图片识别使用腾讯 OCR，录音文件识别使用腾讯录音任务接口。已提交的云端录音识别无法通过本应用撤回；停止操作会停止本应用后续处理，云端仍可能产生用量。文本处理使用服务端配置的翻译模型。音频、待翻译文字及必要的上下文会发送给所选服务。

四、本地设置
音频设备标识、字幕字号和窗口位置等本机偏好保存在本地。文字翻译草稿按账号在本机暂存，清空编辑器可清除当前草稿。字幕浮窗只读取当前会话字幕，不读取账号令牌。

五、用户管理
用户可以在翻译记录、收藏和术语表页面删除自己的记录。收藏为独立快照，删除原始记录后仍会保留，需另行删除。账号信息与服务运行记录按部署方的数据管理规则处理。`;

interface Props { type: 'service' | 'privacy'; onClose: () => void; }

export default function AgreementScreen({ type, onClose }: Props) {
  const title = type === 'service' ? '服务协议' : '隐私政策';
  const content = type === 'service' ? SERVICE_AGREEMENT : PRIVACY_POLICY;
  const closeButton = useRef<HTMLButtonElement>(null);
  useEffect(() => { const previous = document.activeElement as HTMLElement | null; closeButton.current?.focus(); const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); else if (event.key === 'Tab') { event.preventDefault(); closeButton.current?.focus(); } }; window.addEventListener('keydown', escape); return () => { window.removeEventListener('keydown', escape); previous?.focus(); }; }, [onClose]);

  return (
    <div className="fixed inset-0 bg-black/30 flex items-center justify-center z-50 backdrop-blur-sm" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={title} className="bg-white dark:bg-[#141416] rounded-2xl shadow-xl border border-zinc-200 dark:border-zinc-800 max-w-lg w-full mx-4 max-h-[80vh] flex flex-col animate-[scaleIn_150ms_ease-out]" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between px-6 py-4 border-b border-zinc-200 dark:border-zinc-800 shrink-0">
          <div className="flex items-center gap-2.5">
            <FileText className="w-5 h-5 text-teal-700" strokeWidth={1.5}/>
            <h2 className="text-base font-bold text-zinc-900 dark:text-white">{title}</h2>
          </div>
          <button ref={closeButton} type="button" aria-label={`关闭${title}`} onClick={onClose} className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-600 dark:hover:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors">
            <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M18 6L6 18M6 6l12 12"/></svg>
          </button>
        </div>
        <div className="flex-1 overflow-y-auto px-6 py-4">
          <pre className="text-sm text-zinc-600 dark:text-zinc-400 leading-relaxed whitespace-pre-wrap font-sans">{content}</pre>
          <p className="text-xs text-zinc-400 mt-6">AI 实时翻译助手</p>
        </div>
      </div>
    </div>
  );
}
