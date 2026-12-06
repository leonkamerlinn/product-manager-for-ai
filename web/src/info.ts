// The info icon beside a control: when its explanation shows, and where.

/** `peek`: shown while the mouse is over it. `open`: kept open by a click or a tap. */
export type InfoState = 'closed' | 'peek' | 'open';
/** `enter` and `leave`: the mouse. `press`: a click, a tap, Enter or Space. `dismiss`: Esc, or a press elsewhere. */
export type InfoEvent = 'enter' | 'leave' | 'press' | 'dismiss';

export function infoNext(state: InfoState, event: InfoEvent): InfoState {
  switch (event) {
    case 'enter':
      return state === 'closed' ? 'peek' : state;
    case 'leave':
      return state === 'peek' ? 'closed' : state;
    case 'press':
      return state === 'open' ? 'closed' : 'open';
    case 'dismiss':
      return 'closed';
  }
}

/** A mouse that only passes over the icon shows nothing. */
export const SHOW_MS = 120;
/** Time to move the mouse from the icon onto the explanation before it goes. */
export const HIDE_MS = 160;

/**
 * When each event takes effect. The mouse's coming and going wait a moment; a press or a dismiss
 * acts at once, and drops what the mouse had waiting: after a click, the click decides.
 */
export function infoControl(apply: (event: InfoEvent) => void): { send: (event: InfoEvent) => void; stop: () => void } {
  let pending: ReturnType<typeof setTimeout> | undefined;
  return {
    send(event) {
      clearTimeout(pending);
      if (event === 'enter' || event === 'leave') {
        pending = setTimeout(() => apply(event), event === 'enter' ? SHOW_MS : HIDE_MS);
      } else {
        apply(event);
      }
    },
    stop: () => clearTimeout(pending),
  };
}

export interface Size {
  width: number;
  height: number;
}
export interface Rect extends Size {
  left: number;
  top: number;
}

/**
 * Where the explanation goes: under the icon and centred on it, above it when there is room only
 * there, and never past the sides. `area` is the part of the page that shows on the screen.
 * `above`: above the icon whenever there is room, for an icon whose control stands under it.
 */
export function placeBubble(
  icon: Rect,
  bubble: Size,
  area: Size & { left?: number; top?: number },
  { above: preferAbove = false, gap = 6, edge = 8 }: { above?: boolean; gap?: number; edge?: number } = {},
): { left: number; top: number } {
  const areaLeft = area.left ?? 0;
  const areaTop = area.top ?? 0;
  const centred = icon.left + icon.width / 2 - bubble.width / 2;
  const left = Math.max(areaLeft + edge, Math.min(centred, areaLeft + area.width - edge - bubble.width));
  const under = icon.top + icon.height + gap;
  const above = icon.top - gap - bubble.height;
  const roomAbove = above >= areaTop + edge;
  const roomUnder = under + bubble.height <= areaTop + area.height - edge;
  const top = roomAbove && (preferAbove || !roomUnder) ? above : under;
  return { left: Math.round(left), top: Math.round(top) };
}

/**
 * The part of the page that shows on the screen, in the page's own places. A phone's keyboard and a
 * pinch zoom make it smaller than the window; the browser's visual viewport says by how much.
 */
export function visibleArea(
  win: { innerHeight: number; visualViewport?: { offsetLeft: number; offsetTop: number; width: number; height: number } | null },
  pageWidth: number,
): Rect {
  const v = win.visualViewport;
  return v
    ? { left: v.offsetLeft, top: v.offsetTop, width: v.width, height: v.height }
    : { left: 0, top: 0, width: pageWidth, height: win.innerHeight };
}
