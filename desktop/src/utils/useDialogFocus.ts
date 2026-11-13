import { useEffect, useRef, type RefObject } from 'react';

const dialogs: HTMLElement[] = [];
/** Keep keyboard navigation inside the topmost dialog, then restore its trigger. */
export function useDialogFocus<T extends HTMLElement>(ref: RefObject<T | null>, onClose: () => void) {
  const close = useRef(onClose); close.current = onClose;
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const previous = document.activeElement as HTMLElement | null;
    dialogs.push(element);
    const focusable = () => Array.from(element.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex="0"]')).filter(node => node.getClientRects().length > 0);
    (element.querySelector<HTMLElement>('[data-dialog-initial]') || focusable()[0] || element).focus();
    const keydown = (event: KeyboardEvent) => {
      if (dialogs.at(-1) !== element) return;
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close.current(); }
      if (event.key !== 'Tab') return;
      const nodes = focusable(); const first = nodes[0]; const last = nodes.at(-1);
      if (!first) { event.preventDefault(); element.focus(); }
      else if (!element.contains(document.activeElement) || (event.shiftKey && document.activeElement === first) || (!event.shiftKey && document.activeElement === last)) {
        event.preventDefault(); (event.shiftKey ? last : first)?.focus();
      }
    };
    document.addEventListener('keydown', keydown, true);
    return () => {
      document.removeEventListener('keydown', keydown, true);
      const index = dialogs.indexOf(element); if (index >= 0) dialogs.splice(index, 1);
      if (previous?.isConnected) previous.focus();
    };
  }, [ref]);
}
