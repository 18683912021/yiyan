import { LANGUAGES } from '../features/translation/languages';
import type { Language } from '../features/translation/types';
import { useDialogFocus } from '../utils/useDialogFocus';
import { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { BrandMark } from './Brand';
import { translationApi } from '../api/translation';
import { useToast } from './Toast';
import { errorMessage } from '../features/translation/presentation';
export function Onboarding({ onDone }: { onDone: () => void }) {
  const [mode, setMode] = useState('text'); const [language, setLanguage] = useState<Language>('zh'); const [saving, setSaving] = useState(false);
  const ref = useRef<HTMLElement>(null); useDialogFocus(ref, () => { if (!saving) onDone(); });
  const navigate = useNavigate(); const { toast } = useToast();
  return <div className="onboarding"><section ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-label="首次使用设置" className="onboarding-panel"><BrandMark size={42} /><h2>从你需要的翻译开始</h2><p>先选一个常用场景。设备权限会在使用实时翻译时再询问。</p><label htmlFor="onboard-mode">主要用途</label><select id="onboard-mode" className="tr-select w-full" value={mode} onChange={e => setMode(e.target.value)}><option value="text">阅读文字与书面表达</option><option value="live">会议、课程与视频听译</option></select><label htmlFor="onboard-language">常用译文语言</label><select id="onboard-language" className="tr-select w-full" value={language} onChange={e => setLanguage(e.target.value as Language)}>{LANGUAGES.map(item => <option key={item.code} value={item.code}>{item.label}</option>)}</select><footer><button className="tr-text-button" disabled={saving} onClick={onDone}>稍后设置</button><button className="tr-button primary" disabled={saving} onClick={async () => { setSaving(true); try { await translationApi.updatePreferences({ tracks: [{ source: 'system', source_language: language === 'zh' ? 'en' : 'zh', target_language: language }] }); navigate(mode === 'text' ? '/text' : '/translate', { state: { target: language } }); onDone(); } catch (e) { toast(errorMessage(e), 'error'); } finally { setSaving(false); } }}>{saving ? '保存中…' : '开始使用'}</button></footer></section></div>;
}
