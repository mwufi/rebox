/** Choosing an installed question in the explorer, and filling it in. */
import type { ReactNode } from 'react';
import type { Values } from '../lib/explore';
import { nameOf, type Filled, type InstalledQuestion } from '../lib/questions';
import { Button, Select } from '../ui';
import { Field } from './ExploreFilters';
import { QuestionInputs } from './QuestionInputs';

interface Props {
  questions: InstalledQuestion[];
  /** Undefined when the address names one that is not installed. */
  question: InstalledQuestion | undefined;
  given: Values;
  filled: Filled;
  pick: (q: InstalledQuestion) => void;
  change: (values: Values) => void;
  /** Goes on with the question as it is now. */
  update: () => void;
  /** Above the questions, for another way to arrive at one. */
  children?: ReactNode;
  /** Only shows `children`, while something else is being put together there. */
  aside?: boolean;
}

export function ExploreQuestion({ questions, question: q, given, filled, pick, change, update, children, aside }: Props) {
  const several = new Set(questions.map((x) => x.template)).size > 1;
  if (aside) return <div className="explore-ask">{children}</div>;
  return (
    <div className="explore-ask">
      {children}
      <Field label="Question" size="question">
        <Select
          label="Question"
          value={q ? nameOf(q) : null}
          placeholder="Choose a question"
          options={questions.map((x) => ({
            value: nameOf(x),
            label: several ? (
              <>
                {x.title} <span className="muted">{x.from}</span>
              </>
            ) : (
              x.title
            ),
          }))}
          onChange={(name) => pick(questions.find((x) => nameOf(x) === name)!)}
        />
      </Field>
      {q?.note && <p className="explore-note">{q.note}</p>}
      {q && q.inputs.length > 0 && !q.issues?.length && !filled.changed && (
        <div className="explore-filters" role="group" aria-label="What the question needs">
          <QuestionInputs inputs={q.inputs} given={given} problems={filled.problems} change={change} />
        </div>
      )}
      {!q ? (
        <p className="explore-warning" role="alert">
          The question in this link is not on this graph any more.
        </p>
      ) : q.issues?.length ? (
        <div className="explore-warning" role="alert">
          <p>This question no longer fits the kinds and fields of this graph, so it cannot be asked.</p>
          <ul>
            {q.issues.map((i) => (
              <li key={i.path}>{i.message}</li>
            ))}
          </ul>
        </div>
      ) : (
        filled.changed && (
          <div className="explore-custom" role="alert">
            <span>This question has changed since the link was made, so its answer may differ.</span>
            <Button size="sm" onClick={update}>
              Ask it as it is now
            </Button>
          </div>
        )
      )}
    </div>
  );
}
