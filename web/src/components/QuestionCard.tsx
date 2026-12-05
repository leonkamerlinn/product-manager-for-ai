import { useState } from 'react';
import type { QuestionWithAnswer } from '../../../server/domain/types.ts';
import { HelperPanel } from './HelperPanel.tsx';

interface Props {
  taskId: number;
  question: QuestionWithAnswer;
  editable: boolean;
  value: string;
  onChange: (text: string) => void;
}

export function QuestionCard({ taskId, question: q, editable, value, onChange }: Props) {
  const [helper, setHelper] = useState<null | 'explain' | 'suggest'>(null);
  const [helperKey, setHelperKey] = useState(0);
  const inputId = `answer-${q.id}`;

  function openHelper(mode: 'explain' | 'suggest') {
    setHelper(mode);
    setHelperKey((k) => k + 1);
  }

  return (
    <article className={editable && !value.trim() ? 'question unanswered' : 'question'}>
      <label className="q-text" htmlFor={inputId}>
        <span className="q-num">Q{q.idx}</span>
        {q.text}
      </label>
      {q.recommendation && (
        <p className="q-rec">
          <span className="muted">Claude recommends:</span> {q.recommendation}
          {editable && value.trim() !== q.recommendation.trim() && (
            <button type="button" className="linkish q-use" onClick={() => onChange(q.recommendation!)}>
              Use this
            </button>
          )}
        </p>
      )}
      {editable && q.options.length > 0 && (
        <div className="options" role="group" aria-label="Options">
          {q.options.map((o) => (
            <button key={o} type="button" className={value === o ? 'chip on' : 'chip'} onClick={() => onChange(o)}>
              {o}
            </button>
          ))}
        </div>
      )}
      {editable ? (
        <>
          <textarea id={inputId} value={value} rows={2} placeholder="Your answer" onChange={(e) => onChange(e.target.value)} />
          <div className="q-tools">
            <button type="button" className="linkish" onClick={() => openHelper('explain')}>
              Explain this question
            </button>
            <button type="button" className="linkish" onClick={() => openHelper('suggest')}>
              Suggest an answer
            </button>
          </div>
          {helper && (
            <HelperPanel
              key={helperKey}
              taskId={taskId}
              questionId={q.id}
              start={helper}
              onUse={onChange}
              onClose={() => setHelper(null)}
            />
          )}
        </>
      ) : (
        <p className={q.answer?.sent_message_id ? 'q-answer' : 'q-answer muted'}>
          {q.answer?.sent_message_id ? q.answer.text : 'Not answered'}
        </p>
      )}
    </article>
  );
}
