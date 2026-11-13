import { createContext, useContext, useState, useCallback, useEffect, useRef, type ReactNode } from 'react';
import { CheckCircle, XCircle, AlertTriangle, Info, X } from 'lucide-react';
import { useDialogFocus } from '../utils/useDialogFocus';

type ToastItem = { id: number; msg: string; type: ToastType };
type ToastType = 'success' | 'error' | 'warning' | 'info';
type Confirmation = { title: string; msg: string; onOk: () => void | Promise<void> };
interface ToastCtx {
  toast: (msg: string, type?: ToastType) => void;
  confirm: (title: string, msg: string, onOk: Confirmation['onOk']) => void;
}
const Ctx = createContext<ToastCtx>({ toast: () => {}, confirm: () => {} });
export const useToast = () => useContext(Ctx);
let nextId = 0;
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const [cfm, setCfm] = useState<Confirmation | null>(null);
  const dismiss = useCallback((id: number) => setItems(p => p.filter(t => t.id !== id)), []);
  const toast = useCallback((msg: string, type: ToastType = 'info') => {
    const id = nextId++;
    setItems(p => [...p.filter(t => t.msg !== msg), { id, msg, type }].slice(-3));
  }, []);
  const confirm = useCallback((title: string, msg: string, onOk: Confirmation['onOk']) => setCfm({ title, msg, onOk }), []);
  return <Ctx.Provider value={{ toast, confirm }}>{children}
    <div className="workspace-toasts" aria-live="polite" aria-relevant="additions">
      {items.map(item => <ToastMessage key={item.id} item={item} dismiss={dismiss} />)}
    </div>
    {cfm && <ConfirmDialog key={cfm.title} value={cfm} onClose={() => setCfm(null)} onConfirm={async () => { try { await cfm.onOk(); setCfm(current => current === cfm ? null : current); } catch (e) { toast(e instanceof Error ? e.message : '操作失败，请重试', 'error'); throw e; } }} />}
  </Ctx.Provider>;
}
function ConfirmDialog({ value, onClose, onConfirm }: { value: Confirmation; onClose: () => void; onConfirm: () => Promise<void> }) {
  const ref = useRef<HTMLElement>(null); const [busy, setBusy] = useState(false); const running = useRef(false); const backdrop = useRef(false);
  useDialogFocus(ref, () => { if (!running.current) onClose(); });
  return <div className="tr-modal-shade workspace-confirm-shade" onPointerDown={e => { backdrop.current = e.target === e.currentTarget; }} onClick={e => { if (!busy && backdrop.current && e.target === e.currentTarget) onClose(); }}><section ref={ref} tabIndex={-1} role="alertdialog" aria-modal="true" aria-labelledby="confirm-title" aria-describedby="confirm-message" aria-busy={busy} className="workspace-confirm" onClick={e => e.stopPropagation()}>
    <h2 id="confirm-title">{value.title}</h2><p id="confirm-message">{value.msg}</p><footer><button data-dialog-initial className="tr-button" disabled={busy} onClick={onClose}>取消</button><button className="tr-button danger" disabled={busy} onClick={async () => { if (running.current) return; running.current = true; setBusy(true); try { await onConfirm(); } catch { /* Provider presents failure; dialog remains retryable. */ } finally { running.current = false; setBusy(false); } }}>{busy ? '正在处理…' : '确定'}</button></footer>
  </section></div>;
}

function ToastMessage({ item, dismiss }: { item: ToastItem; dismiss: (id: number) => void }) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const remaining = useRef(item.type === 'error' ? 8000 : Math.min(10000, Math.max(4000, item.msg.length * 100)));
  useEffect(() => {
    if (hovered || focused) return;
    const started = Date.now();
    const timer = setTimeout(() => dismiss(item.id), remaining.current);
    return () => { clearTimeout(timer); remaining.current = Math.max(0, remaining.current - (Date.now() - started)); };
  }, [hovered, focused, item.id, dismiss]);
  const Icon = { success: CheckCircle, error: XCircle, warning: AlertTriangle, info: Info }[item.type];
  return <div className={`workspace-toast ${item.type}`} role={item.type === 'error' ? 'alert' : 'status'} onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)} onFocus={() => setFocused(true)} onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setFocused(false); }}>
    <Icon size={17} /><span>{item.msg}</span><button aria-label="关闭通知" onClick={() => dismiss(item.id)}><X size={14} /></button>
  </div>;
}
