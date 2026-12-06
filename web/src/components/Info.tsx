import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { infoControl, infoNext, placeBubble, visibleArea, type InfoState } from '../info.ts';

/**
 * An "i" beside a control, with what the control does. The explanation shows while the mouse is
 * over the icon; a click, a tap, Enter or Space keeps it open. Esc, or a press anywhere else,
 * closes it. `about` names the control for a screen reader: "About Accept plan".
 * `above`: the explanation opens above the icon, for an icon whose control stands under it.
 * Everything inside is a span, so the icon can stand in any line of text or row of buttons.
 */
export function Info({ about, above = false, children }: { about: string; above?: boolean; children: ReactNode }) {
  const [state, setState] = useState<InfoState>('closed');
  const shown = state !== 'closed';
  const wrap = useRef<HTMLSpanElement>(null);
  const icon = useRef<HTMLButtonElement>(null);
  const bubble = useRef<HTMLSpanElement>(null);
  const id = useId();
  // The mouse's coming and going take effect after a moment (see infoControl).
  const [control] = useState(() => infoControl((event) => setState((s) => infoNext(s, event))));
  useEffect(() => control.stop, [control]);

  // Over the page, by the icon, and it follows the icon when anything scrolls.
  useLayoutEffect(() => {
    const b = bubble.current;
    const i = icon.current;
    if (!shown || !b || !i) return;
    // The browser's top layer, where it has one: nothing covers the explanation there, and no
    // scrolling box cuts it off. Without one it is a fixed box above the page.
    try {
      b.showPopover?.();
    } catch {
      // stays a fixed box
    }
    const place = () => {
      const at = placeBubble(
        i.getBoundingClientRect(),
        { width: b.offsetWidth, height: b.offsetHeight },
        visibleArea(window, document.documentElement.clientWidth),
        { above },
      );
      b.style.left = `${at.left}px`;
      b.style.top = `${at.top}px`;
    };
    place();
    window.addEventListener('scroll', place, { capture: true, passive: true });
    window.addEventListener('resize', place);
    // A phone's keyboard coming up or going changes what shows, not the window.
    const view = window.visualViewport;
    view?.addEventListener('resize', place);
    view?.addEventListener('scroll', place);
    return () => {
      window.removeEventListener('scroll', place, { capture: true });
      window.removeEventListener('resize', place);
      view?.removeEventListener('resize', place);
      view?.removeEventListener('scroll', place);
    };
  }, [shown, above]);

  useEffect(() => {
    if (!shown) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') control.send('dismiss');
    };
    const onPress = (e: PointerEvent) => {
      if (!wrap.current?.contains(e.target as Node)) control.send('dismiss');
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPress, true);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPress, true);
    };
  }, [shown, control]);

  return (
    <span
      className="info"
      ref={wrap}
      // A finger has no hover: it taps.
      onPointerEnter={(e) => e.pointerType !== 'touch' && control.send('enter')}
      onPointerLeave={(e) => e.pointerType !== 'touch' && control.send('leave')}
      // Tab moved on to another control.
      onBlur={(e) => e.relatedTarget && !e.currentTarget.contains(e.relatedTarget) && control.send('dismiss')}
    >
      <button
        ref={icon}
        type="button"
        className="info-icon"
        aria-label={`About ${about}`}
        aria-expanded={shown}
        aria-controls={shown ? id : undefined}
        onClick={() => control.send('press')}
      >
        <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
          <circle cx="8" cy="8" r="7.25" fill="none" stroke="currentColor" strokeWidth="1.5" />
          <circle cx="8" cy="4.75" r="1" fill="currentColor" />
          <path d="M8 7.25v4.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
      </button>
      {/* A status, so a screen reader says the explanation when it opens. */}
      <span role="status">
        {shown && (
          <span ref={bubble} id={id} className="info-bubble" popover="manual">
            {children}
          </span>
        )}
      </span>
    </span>
  );
}

/** One control among several in an explanation: its name, then what it does. */
export function InfoItem({ name, children }: { name: string; children: ReactNode }) {
  return (
    <span className="info-item">
      <strong>{name}:</strong> {children}
    </span>
  );
}
