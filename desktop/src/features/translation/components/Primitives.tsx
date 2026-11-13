import { useRef, type ReactNode } from 'react';
import { useDialogFocus } from '../../../utils/useDialogFocus';
import { AlertCircle, LoaderCircle, X } from 'lucide-react';

export function Loading({ label = '正在加载…' }: { label?: string }) {
  return <div className="tr-loading" role="status" aria-live="polite"><LoaderCircle size={20} className="animate-spin" /><span>{label}</span></div>;
}
export function ErrorNotice({ message, retry }: { message: string; retry?: () => void }) {
  return <div role="alert" className="tr-notice error"><AlertCircle size={17} /><span>{message}</span>{retry && <button className="tr-text-button" onClick={retry}>重试</button>}</div>;
}
export function Modal({ title, children, onClose, wide = false, busy = false }: { title: string; children: ReactNode; onClose: () => void; wide?: boolean; busy?: boolean }) {
  const ref = useRef<HTMLElement>(null);
  const backdrop = useRef(false);
  useDialogFocus(ref, () => { if (!busy) onClose(); });
  return <div className="tr-modal-shade" onPointerDown={e => { backdrop.current = e.target === e.currentTarget; }} onClick={e => { if (!busy && backdrop.current && e.target === e.currentTarget) onClose(); }}><section ref={ref} tabIndex={-1} className={`tr-modal ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-busy={busy} aria-label={title} onClick={e => e.stopPropagation()}><header><h2>{title}</h2><button aria-label="关闭" disabled={busy} className="tr-icon-button" onClick={onClose}><X size={19} /></button></header>{children}</section></div>;
}
export function EmptyState({ icon, title, description, action }: { icon: ReactNode; title: string; description: string; action?: ReactNode }) {
  return <div className="tr-empty"><div className="tr-empty-icon">{icon}</div><h2>{title}</h2><p>{description}</p>{action}</div>;
}

export function Drawer({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
  const ref = useRef<HTMLElement>(null);
  const backdrop = useRef(false);
  useDialogFocus(ref, onClose);
  return <div className="workspace-drawer-shade" onPointerDown={e => { backdrop.current = e.target === e.currentTarget; }} onClick={e => { if (backdrop.current && e.target === e.currentTarget) onClose(); }}>
    <aside ref={ref} tabIndex={-1} className="workspace-drawer" role="dialog" aria-modal="true" aria-label={title}>
      <header><h2>{title}</h2><button className="tr-icon-button" aria-label={`关闭${title}`} onClick={onClose}><X size={18} /></button></header><div className="workspace-drawer-body">{children}</div>
    </aside>
  </div>;
}
