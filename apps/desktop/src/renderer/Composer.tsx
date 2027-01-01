// The message box: words, pictures, and which agent gets them.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { AGENT_MODELS, EFFORT_LEVELS } from '../../../../server/domain/types.ts';
import type { Image, Setup } from '../shared/bridge.ts';
import { remember, remembered, runner, store, tell } from './desk.ts';
import { clock, Icon, Reach } from './parts.tsx';
import { elsewhere } from './view.ts';

const TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
const IMAGES_MAX = 10;
const BYTES_MAX = 5 * 1024 * 1024;

const isImage = (type: string): type is Image['media_type'] => TYPES.includes(type);
const address = (i: Image) => `data:${i.media_type};base64,${i.data}`;

async function read(file: File): Promise<Image | null> {
  if (!isImage(file.type)) {
    tell(`${file.name} is not a picture the agent can see. It takes PNG, JPEG, GIF and WebP.`, true);
    return null;
  }
  if (file.size > BYTES_MAX) {
    tell(`${file.name} is larger than 5 MB.`, true);
    return null;
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 32_768) binary += String.fromCharCode(...bytes.subarray(i, i + 32_768));
  return { media_type: file.type, data: btoa(binary) };
}

/** Which account, model and effort, and whether that account's agents reach the owner's tasks. */
export function AgentPicker({ value, onChange, disabled }: { value: Required<Setup>; onChange: (v: Required<Setup>) => void; disabled?: boolean }) {
  const view = runner.use();
  const now = Date.now();
  const desk = view?.status?.profiles.find((p) => p.name === value.account)?.desk;
  const account = (name: string) => {
    const p = view?.status?.profiles.find((x) => x.name === name);
    if (p?.limited_until && Date.parse(p.limited_until) > now) return `${name}, limit until ${clock(p.limited_until)}`;
    return p && !p.ok ? `${name}, not usable` : name;
  };
  return (
    <>
      <select aria-label="Account" disabled={disabled} value={value.account} onChange={(e) => onChange({ ...value, account: e.target.value })}>
        {(view?.accounts ?? [value.account]).map((name) => (
          <option key={name} value={name}>
            {account(name)}
          </option>
        ))}
      </select>
      <select aria-label="Model" disabled={disabled} value={value.model ?? ''} onChange={(e) => onChange({ ...value, model: e.target.value || null })}>
        <option value="">Usual model</option>
        {AGENT_MODELS.map((m) => (
          <option key={m} value={m}>
            {m[0].toUpperCase() + m.slice(1)}
          </option>
        ))}
      </select>
      <select aria-label="Effort" disabled={disabled} value={value.effort ?? ''} onChange={(e) => onChange({ ...value, effort: e.target.value || null })}>
        <option value="">Usual effort</option>
        {EFFORT_LEVELS.map((l) => (
          <option key={l} value={l}>
            {l === 'xhigh' ? 'Very high' : l[0].toUpperCase() + l.slice(1)} effort
          </option>
        ))}
      </select>
      {desk && <Reach state={desk} />}
    </>
  );
}

export interface Draft {
  text: string;
  images: Image[];
}

const together = (...texts: string[]) => texts.filter((t) => t.trim()).join('\n\n');

/** On the way into a message box, by its name. It waits when that box is not on the window. */
const given = store<Record<string, Draft>>({});

/** Puts something into a message box: what the agent had not read, what did not go out, a picture of the preview. */
export function give(name: string, { text, images }: Draft): void {
  given.set((was) => ({ ...was, [name]: { text: together(text, was[name]?.text ?? ''), images: [...images, ...(was[name]?.images ?? [])] } }));
}

export function Composer(p: {
  /** What is typed is kept under this name until it is sent. */
  name: string;
  hint: string;
  setup: Required<Setup>;
  onSetup: (v: Required<Setup>) => void;
  /** The agent works: a message is read at its next step. */
  busy: boolean;
  /** False when it was not taken: the words stay in the box. */
  onSend: (draft: Draft, now: boolean) => Promise<boolean>;
  onStop?: () => void;
  autoFocus?: boolean;
  /** Why nothing can be sent now. What is typed stays. */
  off?: string;
  children?: ReactNode;
}) {
  const [text, setText] = useState(() => remembered(`draft.${p.name}`) ?? '');
  const [images, setImages] = useState<Image[]>([]);
  const [sending, setSending] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const empty = !text.trim() && !images.length;

  useEffect(() => remember(`draft.${p.name}`, text || null), [p.name, text]);
  useEffect(() => {
    if (!p.autoFocus) return;
    elsewhere();
    box.current?.focus();
  }, [p.autoFocus]);
  const mine = given.use()[p.name];
  useEffect(() => {
    if (!mine) return;
    given.set(({ [p.name]: _, ...others }) => others);
    // In front of what is typed already.
    setText((was) => together(mine.text, was));
    setImages((was) => [...mine.images, ...was].slice(0, IMAGES_MAX));
    box.current?.focus();
  }, [mine, p.name]);

  // As high as what is in it, up to a point.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 260)}px`;
  }, [text]);

  async function add(files: Iterable<File>) {
    const read_ = (await Promise.all([...files].map(read))).filter((i): i is Image => i !== null);
    if (images.length + read_.length > IMAGES_MAX) tell(`A message holds ${IMAGES_MAX} pictures.`, true);
    setImages((was) => [...was, ...read_].slice(0, IMAGES_MAX));
  }

  async function send(now: boolean) {
    if (empty || sending || p.off) return;
    setSending(true);
    const draft = { text: text.trim(), images };
    // At once: what is typed from here on is the next message.
    setText('');
    setImages([]);
    const sent = await p.onSend(draft, now).catch(() => false);
    if (!sent) give(p.name, draft);
    setSending(false);
  }

  return (
    <div className="write">
      <div
        className="box"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          void add(e.dataTransfer.files);
        }}
      >
        {p.children}
        {p.off && <p className="note">{p.off}</p>}
        {images.length > 0 && (
          <div className="shots">
            {images.map((image, i) => (
              <span key={i}>
                <img src={address(image)} alt={`Picture ${i + 1}`} />
                <button type="button" className="icon" aria-label={`Remove picture ${i + 1}`} onClick={() => setImages(images.filter((_, n) => n !== i))}>
                  <Icon name="close" />
                </button>
              </span>
            ))}
          </div>
        )}
        <textarea
          ref={box}
          aria-label="Message"
          disabled={!!p.off}
          rows={2}
          value={text}
          placeholder={p.off ? undefined : sending ? 'Sending…' : p.hint}
          onChange={(e) => setText(e.target.value)}
          onPaste={(e) => {
            if (!e.clipboardData.files.length) return;
            e.preventDefault();
            void add(e.clipboardData.files);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void send(e.metaKey);
            }
          }}
        />
        <div className="row wrap">
          <button type="button" className="icon" aria-label="Attach a picture" title="Attach a picture" onClick={() => picker.current?.click()}>
            <Icon name="clip" />
          </button>
          <input
            ref={picker}
            type="file"
            accept={TYPES.join(',')}
            multiple
            hidden
            onChange={(e) => {
              void add(e.target.files ?? []);
              e.target.value = '';
            }}
          />
          <AgentPicker value={p.setup} onChange={p.onSetup} disabled={p.busy} />
          <span className="row send">
            {p.onStop && (
              <button type="button" className="btn" onClick={p.onStop}>
                Stop
              </button>
            )}
            <button type="button" className="btn ink" disabled={empty || sending || !!p.off} title={p.busy ? 'The agent reads it at its next step. ⌘⏎ stops it and sends at once.' : undefined} onClick={() => void send(false)}>
              Send
            </button>
          </span>
        </div>
      </div>
    </div>
  );
}
