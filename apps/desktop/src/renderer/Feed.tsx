// A conversation, or a task's run: what was said, and the steps between.
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Markdown } from '../../../../web/src/components/Markdown.tsx';
import type { FeedEntry } from '../shared/bridge.ts';
import { attempt, desk, onDesk } from './desk.ts';
import { blocksOf, type Block, type Step } from './feed.ts';
import { colour } from './monaco.ts';
import { Icon, Pencil } from './parts.tsx';
import { SuggestCard } from './SuggestCard.tsx';

/** The feed of a chat with what comes in added to it. */
export interface FeedActions {
  onFile: (path: string) => void;
  /** Puts the files back to before a message. */
  onUndo?: (n: number) => void;
  undoable?: Set<number>;
  picture?: (name: string) => Promise<string>;
  /** The chat it is, for what the owner does on a card. */
  chat?: { id: number; project: string };
}

/** The agent's words, with its code in colour. */
export const Words = memo(function Words({ text, writing }: { text: string; writing?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Once it is all there.
    if (ref.current && !writing) void colour(ref.current);
  }, [text, writing]);
  return (
    <div ref={ref} className="words">
      <Markdown>{text}</Markdown>
    </div>
  );
});

function StepRow({ step, live, onFile }: { step: Step; live: boolean; onFile: (path: string) => void }) {
  const [open, setOpen] = useState(false);
  const more = step.out !== undefined || step.whole !== undefined;
  const line = (
    <>
      {live && step.open ? <Pencil /> : <Icon name={step.icon} />}
      <span>
        {step.words} {step.subject && <span className="mono">{step.subject}</span>}
        {step.added ? <span className="plus mono"> +{step.added}</span> : null}
        {step.removed ? <span className="minus mono"> −{step.removed}</span> : null}
        {step.failed && <span className="wrong"> {step.icon === 'run' ? 'ended with an error' : 'did not work'}</span>}
      </span>
    </>
  );
  if (step.file && !step.failed)
    return (
      <button type="button" className="step" onClick={() => onFile(step.file!)}>
        {line}
      </button>
    );
  if (!more) return <div className="step">{line}</div>;
  return (
    <>
      <button type="button" className="step" aria-expanded={open} onClick={() => setOpen(!open)}>
        {line}
      </button>
      {open &&
        (step.icon === 'thought' ? (
          <div className="thought">{step.out}</div>
        ) : (
          <pre className="out" tabIndex={0}>
            {step.whole !== undefined && <span className="asked">{step.whole + '\n'}</span>}
            {step.out || (step.open ? '' : 'It printed nothing.')}
            {step.cut && '\n… and more than is shown here.'}
          </pre>
        ))}
    </>
  );
}

function Picture({ name, get }: { name: string; get: (name: string) => Promise<string> }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let gone = false;
    get(name).then((s) => !gone && setSrc(s), () => {});
    return () => void (gone = true);
  }, [name, get]);
  return src ? <img src={src} alt="A picture you sent" /> : <span className="muted">Picture</span>;
}

const BlockView = memo(function BlockView({ block, live, actions }: { block: Block; live: boolean; actions: FeedActions }) {
  const undo = (n: number | null, words: string) =>
    n !== null && actions.onUndo && actions.undoable?.has(n) ? (
      <button type="button" className="undo" onClick={() => actions.onUndo!(n)}>
        {words}
      </button>
    ) : null;
  switch (block.kind) {
    case 'you':
      return (
        <div className="you">
          {block.images.length > 0 && actions.picture && (
            <div className="shots">
              {block.images.map((name) => (
                <Picture key={name} name={name} get={actions.picture!} />
              ))}
            </div>
          )}
          <p>{block.text}</p>
          {undo(block.n, 'Undo to before this message')}
        </div>
      );
    case 'text':
      return <Words text={block.text} />;
    case 'steps':
      return (
        <div className="steps">
          {block.steps.map((s) => (
            <StepRow key={s.key} step={s} live={live} onFile={actions.onFile} />
          ))}
        </div>
      );
    case 'note':
      return (
        <div className={block.wrong ? 'note wrong' : 'note'}>
          {block.text} {block.command && <code>{block.command}</code>}
          {undo(block.n, 'Undo this')}
        </div>
      );
    case 'suggest':
      return actions.chat ? <SuggestCard chat={actions.chat} card={block.key} tasks={block.tasks} marked={block.marked} newest={block.newest} /> : null;
  }
});

export function Feed({ feed, root, writing, live, asks, actions }: { feed: FeedEntry[]; root: string | null; writing?: { kind: 'text' | 'thinking'; text: string } | null; live: boolean; /** It waits for an answer: the step it is about is in the question. */ asks?: boolean; actions: FeedActions }) {
  const blocks = useMemo(() => {
    const all = blocksOf(feed, root);
    const last = all.at(-1);
    if (asks && last?.kind === 'steps') last.steps = last.steps.filter((s) => !s.open);
    return all;
  }, [feed, root, asks]);
  return (
    <>
      {blocks.map((b, i) => (
        <BlockView key={b.key} block={b} live={live && i === blocks.length - 1} actions={actions} />
      ))}
      {writing?.kind === 'text' && <Words writing text={writing.text} />}
      {live && writing?.kind !== 'text' && (
        <div className="working" role="status">
          <Pencil /> {writing?.kind === 'thinking' ? 'Thinking' : 'Working'}
        </div>
      )}
    </>
  );
}

/** Keeps a column at its end whatever its size becomes, unless the owner scrolled up or opened something to read. */
export function useFollow() {
  const following = useRef(true);
  const ref = useCallback((el: HTMLDivElement | null) => {
    if (!el) return;
    let top = 0;
    let height = 0;
    const atEnd = () => el.scrollHeight - el.scrollTop - el.clientHeight < 60;
    const note = () => {
      top = el.scrollTop;
      height = el.scrollHeight;
    };
    const sized = new ResizeObserver(() => {
      if (following.current) el.scrollTop = el.scrollHeight;
      else following.current = atEnd();
      note();
    });
    sized.observe(el);
    sized.observe(el.firstElementChild!);
    const onScroll = () => {
      if (atEnd()) following.current = true;
      // The browser scrolls too, to hold the text still when something above it comes or goes.
      // That is not the owner: only going up in a column that stayed the same is.
      else if (el.scrollTop < top && el.scrollHeight === height) following.current = false;
      note();
    };
    const onClick = (e: Event) => {
      if ((e.target as Element).closest('summary, [aria-expanded="false"]')) following.current = false;
    };
    el.addEventListener('scroll', onScroll);
    el.addEventListener('click', onClick, true);
    return () => {
      sized.disconnect();
      el.removeEventListener('scroll', onScroll);
      el.removeEventListener('click', onClick, true);
    };
  }, []);
  return { ref, follow: () => (following.current = true) };
}

/** A task's run, read as it is written. */
export function useRunFeed(task: number, name: string | null, running: boolean): FeedEntry[] {
  const [feed, setFeed] = useState<FeedEntry[]>([]);
  const last = useRef(0);
  useEffect(() => {
    setFeed([]);
    last.current = 0;
    if (!name) return;
    let gone = false;
    let busy = false;
    const more = async () => {
      if (busy) return;
      busy = true;
      const fresh = await (last.current ? desk.runFeed(task, name, last.current).catch(() => []) : attempt(() => desk.runFeed(task, name, 0)));
      busy = false;
      if (gone || !fresh?.length) return;
      last.current = fresh.at(-1)!.seq;
      setFeed((was) => [...was, ...fresh]);
    };
    void more();
    const timer = running ? setInterval(() => void more(), 1000) : undefined;
    // Its last words, once it is over.
    const off = onDesk((e) => e.type === 'state' && void more());
    return () => {
      gone = true;
      clearInterval(timer);
      off();
    };
  }, [task, name, running]);
  return feed;
}
