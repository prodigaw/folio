import { useCallback, useEffect, useRef, useState } from 'react';
import { hasOpenOverlay } from '../components/ui/Primitives';

function isTypingTarget(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  const tag = el.tagName;
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    el.isContentEditable ||
    el.getAttribute('role') === 'textbox'
  );
}

function isInsideInteractiveControl(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  const matched = el.closest('button, a[href], [role="button"], [role="menuitem"], [role="option"], summary');
  if (!matched) return false;
  return matched.tagName !== 'TR';
}

export interface UseTableKeyboardNavOptions<T> {
  items: T[];
  getKey: (item: T) => string;
  enabled?: boolean;
  onQuickPeek?: (item: T) => void;
  onOpenResearch?: (item: T) => void;
  onBuy?: (item: T) => void;
  onSell?: (item: T) => void;
}

/**
 * Institutional keyboard navigation for symbol tables:
 * - J / K: move row focus down / up
 * - Space: QuickPeek drawer for active row
 * - Enter: navigate to Research for active row
 * - B / S: open Buy / Sell order ticket for active row
 * - Escape: clear row focus
 *
 * Automatically yields to inputs, modals/drawers (`hasOpenOverlay`), and `G + key` global go-to chords.
 */
export function useTableKeyboardNav<T>({
  items,
  getKey,
  enabled = true,
  onQuickPeek,
  onOpenResearch,
  onBuy,
  onSell,
}: UseTableKeyboardNavOptions<T>) {
  const [activeIndex, setActiveIndex] = useState<number>(-1);
  const rowRefs = useRef<Map<string, HTMLTableRowElement | null>>(new Map());
  const gChordRef = useRef<boolean>(false);
  const gTimerRef = useRef<number | null>(null);

  const latestRef = useRef({
    items,
    getKey,
    activeIndex,
    onQuickPeek,
    onOpenResearch,
    onBuy,
    onSell,
  });
  latestRef.current = {
    items,
    getKey,
    activeIndex,
    onQuickPeek,
    onOpenResearch,
    onBuy,
    onSell,
  };

  useEffect(() => {
    setActiveIndex((prev) => {
      if (prev < 0) return -1;
      if (items.length === 0) return -1;
      return Math.min(prev, items.length - 1);
    });
  }, [items.length]);

  useEffect(() => {
    if (!enabled) return;

    const scrollIndexIntoView = (idx: number) => {
      const { items: curItems, getKey: curGetKey } = latestRef.current;
      const item = curItems[idx];
      if (!item) return;
      const el = rowRefs.current.get(curGetKey(item));
      if (el && typeof el.scrollIntoView === 'function') {
        el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (hasOpenOverlay() || isTypingTarget(e.target)) return;

      const lower = e.key.toLowerCase();

      // Yield to global `g + <key>` navigation chords (e.g. `g s` Settings, `g b` Lab)
      if (gChordRef.current) {
        gChordRef.current = false;
        if (gTimerRef.current) window.clearTimeout(gTimerRef.current);
        return;
      }
      if (lower === 'g') {
        gChordRef.current = true;
        if (gTimerRef.current) window.clearTimeout(gTimerRef.current);
        gTimerRef.current = window.setTimeout(() => {
          gChordRef.current = false;
        }, 850);
        return;
      }

      const {
        items: curItems,
        activeIndex: curActiveIdx,
        onQuickPeek: curQuickPeek,
        onOpenResearch: curOpenResearch,
        onBuy: curBuy,
        onSell: curSell,
      } = latestRef.current;

      if (curItems.length === 0) return;

      if (lower === 'j') {
        e.preventDefault();
        setActiveIndex((prev) => {
          const next = prev < 0 ? 0 : Math.min(curItems.length - 1, prev + 1);
          queueMicrotask(() => scrollIndexIntoView(next));
          return next;
        });
        return;
      }

      if (lower === 'k') {
        e.preventDefault();
        setActiveIndex((prev) => {
          const next = prev < 0 ? curItems.length - 1 : Math.max(0, prev - 1);
          queueMicrotask(() => scrollIndexIntoView(next));
          return next;
        });
        return;
      }

      if (e.key === 'Escape' && curActiveIdx >= 0) {
        setActiveIndex(-1);
        return;
      }

      const activeItem = curActiveIdx >= 0 ? curItems[curActiveIdx] : undefined;
      if (!activeItem) return;

      if ((e.key === ' ' || e.key === 'Enter') && isInsideInteractiveControl(e.target)) {
        return;
      }

      if (e.key === ' ' && curQuickPeek) {
        e.preventDefault();
        curQuickPeek(activeItem);
      } else if (e.key === 'Enter' && curOpenResearch) {
        e.preventDefault();
        curOpenResearch(activeItem);
      } else if (lower === 'b' && curBuy) {
        e.preventDefault();
        curBuy(activeItem);
      } else if (lower === 's' && curSell) {
        e.preventDefault();
        curSell(activeItem);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      gChordRef.current = false;
      if (gTimerRef.current) {
        window.clearTimeout(gTimerRef.current);
        gTimerRef.current = null;
      }
    };
  }, [enabled]);

  const rowRefCallbacks = useRef<Map<string, (el: HTMLTableRowElement | null) => void>>(new Map());

  const registerRowRef = useCallback((key: string, el: HTMLTableRowElement | null) => {
    if (el) rowRefs.current.set(key, el);
    else rowRefs.current.delete(key);
  }, []);

  const getRowRef = useCallback((key: string) => {
    let cb = rowRefCallbacks.current.get(key);
    if (!cb) {
      cb = (el: HTMLTableRowElement | null) => {
        if (el) rowRefs.current.set(key, el);
        else rowRefs.current.delete(key);
      };
      if (rowRefCallbacks.current.size > 256) {
        rowRefCallbacks.current.clear();
      }
      rowRefCallbacks.current.set(key, cb);
    }
    return cb;
  }, []);

  const activeKey = activeIndex >= 0 && items[activeIndex] ? getKey(items[activeIndex]) : null;

  return {
    activeIndex,
    activeKey,
    setActiveIndex,
    registerRowRef,
    getRowRef,
  };
}
