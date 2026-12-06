import { useEffect, useRef, useState, type MouseEvent, type ReactNode, type TouchEvent } from 'react';
import { moveTo, plainClick, position, swipe } from '../viewer.ts';

export interface ViewerImage {
  src: string;
  name: string;
}

/**
 * Images that open in the page. `link(i)` goes on each thumbnail's link: a plain click opens the
 * viewer, and the link still works for a new tab. Render `viewer` once, anywhere.
 */
export function useImageViewer(images: ViewerImage[]): {
  link: (i: number) => { href: string; target: string; rel: string; onClick: (e: MouseEvent) => void };
  viewer: ReactNode;
} {
  const [open, setOpen] = useState<number | null>(null);
  // An image can go away while the viewer is open (removed in another tab): then it closes.
  const index = open !== null && open < images.length ? open : null;
  return {
    link: (i) => ({
      href: images[i].src,
      target: '_blank',
      rel: 'noreferrer',
      onClick: (e) => {
        if (!plainClick(e)) return;
        e.preventDefault();
        setOpen(i);
      },
    }),
    viewer: index === null ? null : <ImageViewer images={images} index={index} onIndex={setOpen} onClose={() => setOpen(null)} />,
  };
}

interface Props {
  images: ViewerImage[];
  index: number;
  onIndex: (i: number) => void;
  onClose: () => void;
}

/** One image at a time over the whole window. A modal dialog: Esc closes it and the keyboard stays inside. */
function ImageViewer({ images, index, onIndex, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  // Fitted to the window, or at its own size when that is bigger and asked for.
  const [actual, setActual] = useState(false);
  const [bigger, setBigger] = useState(false);
  const touch = useRef<{ x: number; y: number } | null>(null);
  const image = images[index];
  const count = position(index, images.length);

  useEffect(() => {
    const d = dialog.current;
    if (!d) return;
    if (!d.open) d.showModal();
    // The dialog itself takes the focus, so the arrow keys work at once and Tab starts at its first control.
    d.focus();
  }, []);
  useEffect(() => {
    setActual(false);
    setBigger(false);
  }, [index]);
  // A control that goes away ("Actual size" on a small image) must not take the keyboard with it.
  useEffect(() => {
    const d = dialog.current;
    if (d && !d.contains(document.activeElement)) d.focus();
  });

  // On the document, not the dialog: the keys work wherever the focus is while the viewer is open.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      const next = moveTo(index, images.length, e.key);
      if (next === index) return;
      e.preventDefault();
      onIndex(next);
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [index, images.length, onIndex]);

  function onTouchEnd(e: TouchEvent) {
    const from = touch.current;
    touch.current = null;
    const to = e.changedTouches[0];
    // Not while zoomed in, by the page or by "Actual size": there a sideways move pans.
    if (!from || !to || actual || (window.visualViewport?.scale ?? 1) > 1.01) return;
    const next = index + swipe(to.clientX - from.x, to.clientY - from.y);
    if (next !== index && next >= 0 && next < images.length) onIndex(next);
  }

  return (
    <dialog ref={dialog} className="viewer" tabIndex={-1} aria-label={`Image ${image.name}`} onClose={onClose}>
      <div className="viewer-bar">
        <span className="viewer-name">{image.name}</span>
        {count && (
          <span className="viewer-steps">
            {/* aria-disabled, not disabled: at an end the button keeps the focus it has. */}
            <button type="button" className="button small" aria-disabled={index === 0} onClick={() => index > 0 && onIndex(index - 1)}>
              Previous
            </button>
            <span className="muted" aria-live="polite">
              {count}
            </span>
            <button
              type="button"
              className="button small"
              aria-disabled={index === images.length - 1}
              onClick={() => index < images.length - 1 && onIndex(index + 1)}
            >
              Next
            </button>
          </span>
        )}
        {bigger && (
          <button type="button" className="linkish" onClick={() => setActual(!actual)}>
            {actual ? 'Fit to window' : 'Actual size'}
          </button>
        )}
        <a href={image.src} target="_blank" rel="noreferrer">
          Open in a new tab
        </a>
        <button type="button" className="button small" onClick={() => dialog.current?.close()}>
          Close
        </button>
      </div>
      <div
        className={actual ? 'viewer-stage actual' : 'viewer-stage'}
        // A click beside the image closes, as on any lightbox.
        onClick={(e) => e.target === e.currentTarget && dialog.current?.close()}
        onTouchStart={(e) => {
          touch.current = e.touches.length === 1 ? { x: e.touches[0].clientX, y: e.touches[0].clientY } : null;
        }}
        onTouchEnd={onTouchEnd}
      >
        <img
          key={image.src}
          src={image.src}
          alt={image.name}
          className={bigger ? 'zoomable' : undefined}
          onLoad={(e) => {
            const img = e.currentTarget;
            setBigger(img.naturalWidth > img.clientWidth + 1 || img.naturalHeight > img.clientHeight + 1);
          }}
          onClick={() => bigger && setActual(!actual)}
        />
      </div>
    </dialog>
  );
}
