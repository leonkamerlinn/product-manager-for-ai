// The agent stopped to ask: may it do this, or which of these does the owner want.
import { useState } from 'react';
import type { ChatView } from '../shared/bridge.ts';
import { wants } from './asks.ts';
import { useSettled } from './desk.ts';

type Question = NonNullable<ChatView['question']>;
interface Choice {
  question: string;
  header?: string;
  options: { label: string; description?: string }[];
  multiSelect?: boolean;
}

export function AskCard({ question, onAnswer }: { question: Question; onAnswer: (a: { allow: boolean; message?: string; answers?: Record<string, string> }) => void }) {
  const [refusing, setRefusing] = useState(false);
  const [message, setMessage] = useState('');
  const ready = useSettled(`${question.id}/${refusing}`);
  if (question.tool === 'AskUserQuestion') return <Choices choices={(question.input.questions as Choice[]) ?? []} ready={ready} onAnswer={onAnswer} />;
  const { words, body, why, rest } = wants(question);
  return (
    <section className="ask" aria-label="The agent asks">
      <p>{words}</p>
      <div>
        <pre className="want" tabIndex={0}>
          {body}
          {rest.map(([name, value], i) => (
            <span key={name} className="muted">
              {i || body ? '\n' : ''}
              {name}: {value}
            </span>
          ))}
        </pre>
        {why && <span className="muted">{why}</span>}
        {refusing && <textarea autoFocus rows={2} aria-label="What it should do instead" placeholder="What should it do instead? You can leave this empty." value={message} onChange={(e) => setMessage(e.target.value)} />}
        <div className="row wrap">
          {refusing ? (
            <>
              <button type="button" className="btn ink" disabled={!ready} onClick={() => onAnswer({ allow: false, ...(message.trim() ? { message: message.trim() } : {}) })}>
                Don't allow
              </button>
              <button type="button" className="btn" disabled={!ready} onClick={() => setRefusing(false)}>
                Back
              </button>
            </>
          ) : (
            <>
              <button type="button" className="btn ink" disabled={!ready} onClick={() => onAnswer({ allow: true })}>
                Allow
              </button>
              <button type="button" className="btn" disabled={!ready} onClick={() => setRefusing(true)}>
                Don't allow…
              </button>
            </>
          )}
        </div>
      </div>
    </section>
  );
}

function Choices({ choices, ready, onAnswer }: { choices: Choice[]; ready: boolean; onAnswer: (a: { allow: boolean; answers?: Record<string, string> }) => void }) {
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
          <button type="button" className="btn ink" disabled={!all || !ready} onClick={() => onAnswer({ allow: true, answers: Object.fromEntries(choices.map((c, i) => [c.question, answer(i).join(', ')])) })}>
            Answer
          </button>
          <button type="button" className="btn" disabled={!ready} onClick={() => onAnswer({ allow: false })}>
            Don't answer
          </button>
        </div>
      </div>
    </section>
  );
}
