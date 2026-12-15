import React, { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';

// --- Shared Overlay Stack & Ref-Counted Body Scroll Lock ---
const overlayStack: symbol[] = [];
let scrollLockCount = 0;
let savedBodyOverflow: string | null = null;

export function hasOpenOverlay(): boolean {
  return overlayStack.length > 0;
}

export function pushOverlayToken(label = 'popover'): symbol {
  const token = Symbol(label);
  overlayStack.push(token);
  return token;
}

export function popOverlayToken(token: symbol): void {
  const idx = overlayStack.lastIndexOf(token);
  if (idx !== -1) overlayStack.splice(idx, 1);
}

export function isTopOverlayToken(token: symbol): boolean {
  return overlayStack[overlayStack.length - 1] === token;
}

export function acquireBodyScrollLock(): void {
  if (typeof document === 'undefined') return;
  if (scrollLockCount === 0) {
    savedBodyOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
  }
  scrollLockCount += 1;
}

export function releaseBodyScrollLock(): void {
  if (typeof document === 'undefined' || scrollLockCount === 0) return;
  scrollLockCount -= 1;
  if (scrollLockCount === 0) {
    document.body.style.overflow = savedBodyOverflow ?? '';
    savedBodyOverflow = null;
  }
}

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function useDialogOverlay(
  open: boolean,
  onClose: () => void,
  dialogRef: React.RefObject<HTMLElement | null>,
  options: { autoFocus?: boolean } = {}
): void {
  const { autoFocus = true } = options;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    const token = Symbol('overlay');
    overlayStack.push(token);
    acquireBodyScrollLock();

    const prevFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    let raf = 0;
    if (autoFocus) {
      raf = window.requestAnimationFrame(() => {
        const el = dialogRef.current;
        if (!el || el.contains(document.activeElement)) return;
        const focusables = Array.from(el.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
          (node) => node.offsetParent !== null || node.getClientRects().length > 0
        );
        const first = focusables[0];
        if (first) first.focus();
        else el.focus();
      });
    }

    const onKey = (e: KeyboardEvent) => {
      if (overlayStack[overlayStack.length - 1] !== token) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        onCloseRef.current();
        return;
      }
      if (e.key === 'Tab' && dialogRef.current) {
        const focusables = Array.from(dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
          (node) => node.offsetParent !== null || node.getClientRects().length > 0
        );
        if (focusables.length === 0) {
          e.preventDefault();
          dialogRef.current.focus();
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement as HTMLElement | null;
        if (e.shiftKey) {
          if (!active || active === first || !dialogRef.current.contains(active)) {
            e.preventDefault();
            last.focus();
          }
        } else {
          if (!active || active === last || !dialogRef.current.contains(active)) {
            e.preventDefault();
            first.focus();
          }
        }
      }
    };

    window.addEventListener('keydown', onKey);
    return () => {
      if (raf) window.cancelAnimationFrame(raf);
      window.removeEventListener('keydown', onKey);
      const idx = overlayStack.lastIndexOf(token);
      if (idx !== -1) overlayStack.splice(idx, 1);
      releaseBodyScrollLock();
      if (prevFocused && document.contains(prevFocused)) {
        prevFocused.focus();
      }
    };
  }, [open, dialogRef, autoFocus]);
}

export function renderPortal(node: React.ReactNode): React.ReactNode {
  return typeof document !== 'undefined' && document.body ? createPortal(node, document.body) : node;
}
