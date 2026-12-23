import { useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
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

export function useGlobalHotkeys(
  onOpenCommandPalette: () => void,
  modalOpen: boolean,
  defaultResearchSymbol = 'NVDA'
) {
  const navigate = useNavigate();
  const gTimer = useRef<number | null>(null);
  const awaitingG = useRef(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        onOpenCommandPalette();
        return;
      }

      if (modalOpen || hasOpenOverlay() || isTypingTarget(e.target)) return;

      if (e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        onOpenCommandPalette();
        return;
      }

      if (awaitingG.current) {
        awaitingG.current = false;
        if (gTimer.current) window.clearTimeout(gTimer.current);
        const k = e.key.toLowerCase();
        if (k === 'c' || k === 'o') { e.preventDefault(); navigate('/cockpit'); }
        else if (k === 'p') { e.preventDefault(); navigate('/portfolio'); }
        else if (k === 'r') {
          e.preventDefault();
          const sym = (defaultResearchSymbol || 'NVDA').trim().toUpperCase() || 'NVDA';
          navigate(`/research/${encodeURIComponent(sym)}`);
        }
        else if (k === 'l') { e.preventDefault(); navigate('/ledger'); }
        else if (k === 'd' || k === 'i') { e.preventDefault(); navigate('/radar'); }
        else if (k === 'b') { e.preventDefault(); navigate('/lab'); }
        else if (k === 's') { e.preventDefault(); navigate('/settings'); }
        return;
      }

      if (e.key.toLowerCase() === 'g' && !e.metaKey && !e.ctrlKey && !e.altKey) {
        awaitingG.current = true;
        if (gTimer.current) window.clearTimeout(gTimer.current);
        gTimer.current = window.setTimeout(() => {
          awaitingG.current = false;
        }, 800);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      awaitingG.current = false;
      if (gTimer.current) {
        window.clearTimeout(gTimer.current);
        gTimer.current = null;
      }
    };
  }, [navigate, onOpenCommandPalette, modalOpen, defaultResearchSymbol]);
}
