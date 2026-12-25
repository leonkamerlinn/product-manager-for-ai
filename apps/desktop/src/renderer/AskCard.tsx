// The agent stopped to ask: may it do this, or which of these does the owner want.
import { useState } from 'react';
import type { ChatView } from '../shared/bridge.ts';

type Question = NonNullable<ChatView['question']>;
interface Choice {
  question: string;
  header?: string;
  options: { label: string; description?: string }[];
  multiSelect?: boolean;
}

/** What it wants to do, in full: the owner decides on what is here. */
function wants({ tool, input }: Question): { words: string; body: string; why: string } {
  const text = (v: unknown) => (typeof v === 'string' ? v : '');
  const why = text(input.description);
  if (tool === 'Bash') return { words: 'The agent asks: may it run this?', body: text(input.command), why };
  if (['Edit', 'MultiEdit', 'Write', 'NotebookEdit'].includes(tool)) return { words: 'The agent asks: may it change this file?', body: `${text(input.file_path) || text(input.notebook_path)}\n\n${text(input.new_string) || text(input.content) || text(input.new_source)}`.trim(), why };
  if (tool === 'Read') return { words: 'The agent asks: may it read this file?', body: text(input.file_path), why };
  if (tool === 'WebFetch') return { words: 'The agent asks: may it open this page?', body: text(input.url), why: text(input.prompt) };
  if (tool === 'ExitPlanMode') return { words: 'The agent has a plan. May it start?', body: text(input.plan), why: '' };
  const mcp = /^mcp__(.+?)__(.+)$/.exec(tool);
  return { words: `The agent asks: may it use ${mcp ? `${mcp[2]} of ${mcp[1]}` : tool}?`, body: JSON.stringify(input, null, 2), why };
}

export function AskCard({ question, onAnswer }: { question: Question; onAnswer: (a: { allow: boolean; message?: string; answers?: Record<string, string> }) => void }) {
  const [refusing, setRefusing] = useState(false);
  const [message, setMessage] = useState('');
  if (question.tool === 'AskUserQuestion') return <Choices choices={(question.input.questions as Choice[]) ?? []} onAnswer={onAnswer} />;
  const { words, body, why } = wants(question);
  return (
    <section className="ask" aria-label="The agent asks">
      <p>{words}</p>
      <div>
        <pre className="want" tabIndex={0}>
          {body}
        </pre>
        {why && <span className="muted">{why}</span>}
        {refusing && <textarea autoFocus rows={2} aria-label="What it should do instead" placeholder="What should it do instead? You can leave this empty." value={message} onChange={(e) => setMessage(e.target.value)} />}
        <div className="row wrap">
          {refusing ? (
            <>
              <button type="button" className="btn ink" onClick={() => onAnswer({ allow: false, ...(message.trim() ? { message: message.trim() } : {}) })}>
                Don't allow
              </button>
              <button type="button" className="btn" onClick={() => setRefusing(false)}>
                Back
              </button>
            </>
          ) : (
            <>
              <button type="button" className="btn ink" onClick={() => onAnswer({ allow: true })}>
                Allow
              </button>
              <button type="button" className="btn" onClick={() => setRefusing(true)}>
                Don't allow…
              </button>
            </>
          )}
        </div>
      </div>
    </section>
  );
}

function Choices({ choices, onAnswer }: { choices: Choice[]; onAnswer: (a: { allow: boolean; answers?: Record<string, string> }) => void }) {
  const [picked, setPicked] = useState<Record<number, string[]>>({});
  const [other, setOther] = useState<Record<number, string>>({});
  const answer = (i: number) => [...(picked[i] ?? []), ...(other[i]?.trim() ? [other[i].trim()] : [])];
  const all = choices.every((_, i) => answer(i).length > 0);
  return (
    <section className="ask" aria-label="The agent asks">
      <p>{choices.length === 1 ? 'The agent asks you to choose' : `The agent asks you ${choices.length} questions`}</p>
      <div>
        {choices.map((c, i) => (
          <fieldset key={i}>
            <legend>{c.question}</legend>
            {c.options.map((o) => {
              const on = picked[i]?.includes(o.label) ?? false;
              return (
                <label key={o.label} className="opt">
                  <input
                    type={c.multiSelect ? 'checkbox' : 'radio'}
                    name={`q${i}`}
                    checked={on}
                    onChange={() => {
                      setPicked({ ...picked, [i]: c.multiSelect ? (on ? picked[i].filter((l) => l !== o.label) : [...(picked[i] ?? []), o.label]) : [o.label] });
                      if (!c.multiSelect) setOther({ ...other, [i]: '' });
                    }}
                  />
                  <span>
                    {o.label}
                    {o.description && <small>{o.description}</small>}
                  </span>
                </label>
              );
            })}
            <input
              type="text"
              aria-label={`Another answer to: ${c.question}`}
              placeholder="Or in your own words"
              value={other[i] ?? ''}
              onChange={(e) => {
                setOther({ ...other, [i]: e.target.value });
                if (!c.multiSelect && e.target.value) setPicked({ ...picked, [i]: [] });
              }}
            />
          </fieldset>
        ))}
        <div className="row wrap">
          <button type="button" className="btn ink" disabled={!all} onClick={() => onAnswer({ allow: true, answers: Object.fromEntries(choices.map((c, i) => [c.question, answer(i).join(', ')])) })}>
            Answer
          </button>
          <button type="button" className="btn" onClick={() => onAnswer({ allow: false })}>
            Don't answer
          </button>
        </div>
      </div>
    </section>
  );
}
