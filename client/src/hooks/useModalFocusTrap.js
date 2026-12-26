import { useEffect, useRef } from 'react';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])'
].join(', ');

export function useModalFocusTrap(isOpen, onClose, returnFocusRef, options) {
  const dialogRef = useRef(null);
  const previousFocusRef = useRef(null);
  const onCloseRef = useRef(onClose);
  const optionsRef = useRef(options);
  onCloseRef.current = onClose;
  optionsRef.current = options;

  useEffect(() => {
    if (!isOpen) return;

    const mountedDialog = dialogRef.current;
    previousFocusRef.current =
      typeof document !== 'undefined' ? document.activeElement : null;

    const getFocusable = () => {
      const root = dialogRef.current;
      if (!root) return [];
      return Array.from(root.querySelectorAll(FOCUSABLE_SELECTOR)).filter(
        (el) => !el.hasAttribute('disabled') && el.getAttribute('aria-hidden') !== 'true'
      );
    };

    const focusInitial = () => {
      const root = dialogRef.current;
      if (!root || root.contains(document.activeElement)) return;
      const focusables = getFocusable();
      if (focusables.length > 0) {
        focusables[0].focus();
      } else {
        root.focus();
      }
    };

    focusInitial();

    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (typeof onCloseRef.current === 'function') {
          onCloseRef.current();
        }
        return;
      }
      if (e.key === 'Tab') {
        const focusables = getFocusable();
        if (focusables.length === 0) {
          e.preventDefault();
          dialogRef.current?.focus();
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement;
        if (!dialogRef.current?.contains(active)) {
          e.preventDefault();
          first.focus();
          return;
        }
        if (e.shiftKey && active === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && active === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      const prev = previousFocusRef.current;
      previousFocusRef.current = null;
      const shouldRestore =
        typeof optionsRef.current?.shouldRestoreFocus === 'function'
          ? optionsRef.current.shouldRestoreFocus()
          : true;
      if (!shouldRestore || typeof document === 'undefined') return;
      const preferred = returnFocusRef?.current;
      const isRestorable = (el) =>
        Boolean(
          el &&
            el !== document.body &&
            el !== document.documentElement &&
            typeof el.focus === 'function' &&
            el.isConnected !== false
        );
      const target = isRestorable(preferred) ? preferred : isRestorable(prev) ? prev : null;
      if (target) {
        target.focus({ preventScroll: true });
        return;
      }
      const active = document.activeElement;
      const focusWasLost =
        !active ||
        active === document.body ||
        active === document.documentElement ||
        (mountedDialog && mountedDialog.contains(active));
      if (!focusWasLost) return;
      const mainEl = document.querySelector('main');
      const fallback = mainEl?.querySelector('h1') || mainEl;
      if (fallback && typeof fallback.focus === 'function') {
        if (!fallback.hasAttribute('tabindex')) {
          fallback.setAttribute('tabindex', '-1');
        }
        fallback.focus({ preventScroll: true });
      }
    };
  }, [isOpen]);

  return dialogRef;
}
