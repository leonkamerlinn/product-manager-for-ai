// Small parts used all over the window.
import { Component, useEffect, useRef, type ReactNode } from 'react';
import type { DeskState } from '../../../../runner/desks.ts';
import type { StepIcon } from './feed.ts';
import { store } from './desk.ts';

const PATHS: Record<string, string> = {
  read: 'M3 2.5h7l3 3v8H3zM5.5 8h5M5.5 10.5h5',
  edit: 'M10.5 3l2.5 2.5L6 12.5l-3 .5.5-3z',
  run: 'M3 4l4 4-4 4M8.5 12H13',
  thought: 'M8 2.5a4 4 0 00-2.3 7.3V12h4.600V9.800A4 4 0 008 2.5zM6.5 14h3',
  web: 'M8 2.5a5.5 5.5 0 100 11 5.5 5.5 0 000-11zM2.5 8h11M8 2.5c3.200 3.200 3.200 7.800 0 11M8 2.5c-3.200 3.200-3.200 7.800 0 11',
  ask: 'M3 3h10v8H7l-3 2.5V11H3z',
  tool: 'M8 5.5a2.5 2.5 0 100 5 2.5 2.5 0 000-5zM8 2.5v1.5M8 12v1.5M2.5 8H4M12 8h1.5M4.100 4.100l1.100 1.100M10.800 10.800l1.100 1.100M11.900 4.100l-1.100 1.100M5.200 10.800l-1.100 1.100',
  menu: 'M2.5 4.5h11M2.5 8h11M2.5 11.5h11',
  wide: 'M9.5 2.5h4v4M6.5 13.5h-4v-4M13.5 2.5L9 7M2.5 13.5L7 9',
  find: 'M7 3a4 4 0 100 8 4 4 0 000-8zM10 10l3.5 3.5',
  clip: 'M12 7.5l-4.5 4.5a2.5 2.5 0 01-3.5-3.5L9 3.5a1.700 1.700 0 012.400 2.400L6.700 10.600',
  again: 'M13 8a5 5 0 11-1.5-3.5M13 2.5v3h-3',
  close: 'M4 4l8 8M12 4l-8 8',
  plus: 'M8 3v10M3 8h10',
  more: 'M3.5 8h.01M8 8h.01M12.5 8h.01',
  folder: 'M2.5 4h4l1.5 1.5h5.5v7h-11z',
  split: 'M2.5 3h11v10h-11zM8 3v10',
  branch: 'M5 5.200v5.600M5 2.200a1.500 1.500 0 100 3 1.500 1.500 0 000-3zM5 10.800a1.500 1.500 0 100 3 1.500 1.500 0 000-3zM11 3.700a1.500 1.500 0 100 3 1.500 1.500 0 000-3zM11 6.700c0 2.300-2.500 2.300-6 2.600',
  check: 'M3 8.500l3.300 3.300L13 5',
  up: 'M4.500 10L8 6.500l3.500 3.500',
  settings: 'M3 4.5h6M12 4.5h1M3 8h1M7 8h6M3 11.5h5M11 11.5h2M10.5 3v3M5.5 6.5v3M9.5 10v3',
};

export function Icon({ name }: { name: StepIcon | keyof typeof PATHS }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  );
}

/** The mark of work going on: a pencil line being drawn. */
export const Pencil = () => (
  <svg className="draw" viewBox="0 0 16 8" aria-hidden="true">
    <path d="M1 5c2-4 3-4 4.5-1s3 3 4.5 0 3-3 5 0" />
  </svg>
);

/** How many things lie over the window: what is not the page's own (the preview) makes room. */
export const over = store(0);

export function Dialog({ label, className, onClose, children }: { label: string; className?: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    ref.current?.showModal();
    over.set((n) => n + 1);
    return () => {
      over.set((n) => n - 1);
      before?.focus?.();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className={className}
      aria-label={label}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => e.target === ref.current && onClose()}
    >
      {children}
    </dialog>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <h2>{title}</h2>
      {children}
    </div>
  );
}

/** A part that breaks says so in its own place; the rest of the window goes on. */
export class Guarded extends Component<{ name: string; children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <Empty title={`${this.props.name} stopped working`}>
        <p>{this.state.error.message}</p>
        <button className="btn" onClick={() => this.setState({ error: null })}>
          Try again
        </button>
      </Empty>
    );
  }
}

export function ago(iso: string, now = Date.now()): string {
  const minutes = Math.floor((now - Date.parse(iso)) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 48 * 60) return `${Math.floor(minutes / 60)} h`;
  return `${Math.floor(minutes / 1440)} days`;
}
/** Whether an account's agents reach the owner's tasks. */
export const REACH: Record<DeskState, string> = {
  connected: 'connected to Plan desk',
  'signed-out': 'not signed in to Plan desk',
  missing: 'not connected to Plan desk',
  failed: 'no answer from Plan desk',
};

/** In a narrow box it leaves out of what. */
export function Reach({ state }: { state: DeskState }) {
  const [words, rest] = REACH[state].split(/ (?=(?:to|from) Plan desk$)/);
  return (
    <span className="reach" data-ok={state === 'connected'} title={state === 'connected' ? 'The agent can see your tasks.' : 'The agent cannot see your tasks. When you send a message, the chat says what helps.'}>
      <span>
        {words[0].toUpperCase() + words.slice(1)}
        <span className="desk"> {rest}</span>
      </span>
    </span>
  );
}

export const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
