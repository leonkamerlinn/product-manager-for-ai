import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, type HelperModels, type HelperReply } from '../api.ts';
import type { HelperSection } from '../../../server/helper.ts';
import { Markdown } from './Markdown.tsx';

interface Turn {
  role: 'user' | 'helper';
  text: string;
  answer?: string | null;
  model?: HelperReply['model'];
  usage?: HelperReply['usage'];
}

/** The links that open the helper on each section, and the panel's hint and placeholder for it. */
const SECTION_COPY: Record<HelperSection, { explain: string; ask: string; hint: string }> = {
  description: {
    explain: 'Explain the task',
    ask: 'Ask about the task',
    hint: "Ask anything about the task: what it means, what's missing, what to tell Claude.",
  },
  plan: {
    explain: 'Explain this plan',
    ask: 'Ask about the plan',
    hint: 'Ask anything about the plan: why Claude chose it, what it changes, what you will notice.',
  },
  progress: {
    explain: 'Explain the progress',
    ask: 'Ask about the progress',
    hint: "Ask anything about Claude's progress: what it did, what a term means, what is left.",
  },
  tests: {
    explain: 'Explain the steps',
    ask: 'Ask about the steps',
    hint: 'Ask anything about the test steps: how to do one, what it checks, what to note if it fails.',
  },
  check: {
    explain: "Explain Claude's check",
    ask: 'Ask about the check',
    hint: "Ask anything about Claude's check: what it found, what to do next.",
  },
};

interface Props {
  taskId: number;
  /** The question to help with. Without one, the helper is about `section`. */
  questionId?: number;
  /** The part of the task page the helper is about (the plan when left out). */
  section?: HelperSection;
  /** The first request, sent on open. `null` waits for the user's own question. */
  start: 'explain' | 'suggest' | null;
  /** Copies a suggested answer into the answer box (questions only). */
  onUse?: (answer: string) => void;
  /** Saves what the user is still typing (e.g. a test note), so the helper sees it. */
  beforeAsk?: () => Promise<void>;
  onClose: () => void;
}

const MODEL_KEY = 'pm.helperModel';

function storedModel(): string | undefined {
  try {
    return localStorage.getItem(MODEL_KEY) ?? undefined;
  } catch {
    return undefined;
  }
}

function storeModel(key: string) {
  try {
    localStorage.setItem(MODEL_KEY, key);
  } catch {
    // storage unavailable: the choice lasts until reload
  }
}

let modelsOnce: Promise<HelperModels> | null = null;
function loadModels(): Promise<HelperModels> {
  modelsOnce ??= api.helperModels().catch((e) => {
    modelsOnce = null;
    throw e;
  });
  return modelsOnce;
}

function usageLine(t: Turn): string | null {
  if (!t.model) return null;
  const parts = [t.model.label];
  if (t.usage) {
    parts.push(`${(t.usage.inputTokens + t.usage.outputTokens).toLocaleString()} tokens`);
    const cost = t.usage.costUsd < 0.01 ? t.usage.costUsd.toFixed(4) : t.usage.costUsd.toFixed(2);
    parts.push(`${t.usage.costEstimated ? '≈ ' : ''}$${cost}`);
  }
  return parts.join(' · ');
}

/** Explains a question or the plan, or drafts an answer. Lives only in the browser; nothing here is sent to Claude. */
export function HelperPanel({ taskId, questionId, section = 'plan', start, onUse, beforeAsk, onClose }: Props) {
  const copy = SECTION_COPY[section];
  const [turns, setTurns] = useState<Turn[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [input, setInput] = useState('');
  const [models, setModels] = useState<HelperModels | null>(null);
  const [model, setModel] = useState<string | undefined>(storedModel);
  const startedRef = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const inflight = useRef<AbortController | null>(null);

  useEffect(() => {
    loadModels()
      .then((m) => {
        setModels(m);
        setModel((cur) => (cur && m.models.some((x) => x.key === cur) ? cur : m.default));
      })
      .catch(() => {
        // the picker stays hidden; the server picks its default model
      });
    return () => inflight.current?.abort();
  }, []);

  async function ask(mode: 'explain' | 'suggest' | 'ask', message?: string) {
    const ac = new AbortController();
    inflight.current = ac;
    setBusy(true);
    setError(null);
    const history = turns.map((t) => ({ role: t.role, text: t.text }));
    const shown: Turn[] = message
      ? [...turns, { role: 'user', text: message }]
      : mode === 'suggest'
        ? [...turns, { role: 'user', text: 'Suggest an answer.' }]
        : turns;
    setTurns(shown);
    try {
      await beforeAsk?.();
      const r = await api.helper(taskId, { mode, questionId, section: questionId ? undefined : section, message, history, model }, ac.signal);
      setTurns([...shown, { role: 'helper', text: r.text, answer: r.answer, model: r.model, usage: r.usage }]);
    } catch (e) {
      if (ac.signal.aborted) {
        setTurns(turns);
        return;
      }
      setError((e as Error).message);
    } finally {
      if (inflight.current === ac) {
        inflight.current = null;
        setBusy(false);
      }
    }
  }

  useEffect(() => {
    if (startedRef.current) return;
    startedRef.current = true;
    if (start) void ask(start);
    else inputRef.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function followUp(e: FormEvent) {
    e.preventDefault();
    const msg = input.trim();
    if (!msg || busy) return;
    setInput('');
    void ask('ask', msg);
  }

  function pickModel(key: string) {
    setModel(key);
    storeModel(key);
  }

  function cancel() {
    inflight.current?.abort();
  }

  return (
    <div className="helper" aria-live="polite">
      <div className="helper-head">
        <span>Helper</span>
        <span className="muted small">Only you see this. Nothing here is sent to Claude.</span>
        <button type="button" className="linkish" onClick={onClose}>
          Close
        </button>
      </div>
      {models && models.models.length > 1 && (
        <label className="helper-model small">
          <span className="muted">Model</span>
          <select value={model ?? models.default} onChange={(e) => pickModel(e.target.value)} disabled={busy}>
            {models.models.map((m) => (
              <option key={m.key} value={m.key}>
                {m.label} ({m.vendor})
              </option>
            ))}
          </select>
        </label>
      )}
      {turns.map((t, i) =>
        t.role === 'user' ? (
          <p key={i} className="helper-you">
            {t.text}
          </p>
        ) : (
          <div key={i} className="helper-reply">
            {t.answer && onUse ? (
              <>
                <div className="suggestion">
                  <Markdown>{t.answer}</Markdown>
                  <button type="button" className="button small" onClick={() => onUse(t.answer!)}>
                    Use as my answer
                  </button>
                </div>
                <Markdown>{t.text.replace(/^[\s\S]*?WHY:\s*/, '')}</Markdown>
              </>
            ) : (
              <Markdown>{t.text}</Markdown>
            )}
            {usageLine(t) && <p className="helper-usage muted small">{usageLine(t)}</p>}
          </div>
        ),
      )}
      {busy && (
        <p className="muted helper-busy">
          Asking the helper… this takes a few seconds.
          <button type="button" className="linkish" onClick={cancel}>
            Cancel
          </button>
        </p>
      )}
      {error && <p className="error">{error}</p>}
      {start === null && !turns.length && !busy && (
        <p className="muted small">{copy.hint}</p>
      )}
      <form className="helper-ask" onSubmit={followUp}>
        <input
          ref={inputRef}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder={turns.length || questionId ? 'Ask a follow-up' : copy.ask}
          aria-label={questionId ? 'Ask the helper' : copy.ask}
          disabled={busy}
        />
        <button type="submit" className="button small" disabled={busy || !input.trim()}>
          Ask
        </button>
        {questionId !== undefined && (
          <button type="button" className="button small" disabled={busy} onClick={() => ask('suggest')}>
            Suggest an answer
          </button>
        )}
      </form>
    </div>
  );
}

/** Explain / Ask links for one section of the task page, and the helper they open. Nothing is sent to Claude. */
export function SectionHelper({
  taskId,
  section,
  beforeAsk,
}: {
  taskId: number;
  section: HelperSection;
  beforeAsk?: () => Promise<void>;
}) {
  // undefined: closed. Each click restarts the panel.
  const [start, setStart] = useState<'explain' | null | undefined>(undefined);
  const [key, setKey] = useState(0);
  const copy = SECTION_COPY[section];
  function open(mode: 'explain' | null) {
    setStart(mode);
    setKey((k) => k + 1);
  }
  return (
    <>
      <div className="q-tools section-tools">
        <button type="button" className="linkish" onClick={() => open('explain')}>
          {copy.explain}
        </button>
        <button type="button" className="linkish" onClick={() => open(null)}>
          {copy.ask}
        </button>
      </div>
      {start !== undefined && (
        <HelperPanel key={key} taskId={taskId} section={section} start={start} beforeAsk={beforeAsk} onClose={() => setStart(undefined)} />
      )}
    </>
  );
}
