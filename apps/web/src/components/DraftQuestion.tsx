/**
 * Asking in ordinary words. The server proposes one of the installed questions; the person sees how each
 * word was read, changes it, and decides whether to ask it. Nothing is asked, kept or put in the address before that.
 */
import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { QuestionDraft } from '../api';
import type { Values } from '../lib/explore';
import { displayName } from '../lib/format';
import { useApi } from '../lib/hooks';
import { heldBy, useFilled, type InstalledQuestion } from '../lib/questions';
import { Button, Input } from '../ui';
import { Field } from './ExploreFilters';
import { QuestionInputs } from './QuestionInputs';

interface Props {
  questions: InstalledQuestion[];
  /** Asks the question, as if it had been filled in by hand. */
  ask: (q: InstalledQuestion, given: Values) => void;
  /** Whether a draft is on screen, instead of a question and its answer. */
  opened: (open: boolean) => void;
}

export function DraftQuestion({ questions, ask, opened }: Props) {
  const client = useApi();
  const [text, write] = useState('');
  const [draft, show] = useState<QuestionDraft>();
  const [given, give] = useState<Values>({});
  const [busy, wait] = useState(false);
  const [error, fail] = useState('');
  const box = useRef<HTMLInputElement>(null);
  const asking = useRef<AbortController>();
  const open = !!draft;
  useEffect(() => {
    opened(open);
    return () => opened(false);
  }, [open]);
  useEffect(() => () => asking.current?.abort(), []);

  const q = draft?.template ? questions.find((x) => x.template === draft.template && x.id === draft.question) : undefined;
  const filled = useFilled(q, given, draft?.revision);
  const read = async (words: string) => {
    asking.current?.abort();
    const ctl = (asking.current = new AbortController());
    write(words);
    fail('');
    wait(true);
    try {
      const next = await client.draftQuestion(words, { signal: ctl.signal });
      if (ctl.signal.aborted) return;
      // What is not clear is left empty, so that a default cannot slip in for it.
      const needs = next.state === 'clarify' ? next.needs.map((n) => [n.input, '']) : [];
      give(Object.fromEntries([...needs, ...Object.entries(next.values ?? {}).map(([id, v]) => [id, String(v)])]));
      show(next);
    } catch (e) {
      if (!ctl.signal.aborted) fail((e as Error).message);
    } finally {
      if (!ctl.signal.aborted) wait(false);
    }
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (text.trim()) void read(text.trim());
  };
  const cancel = () => {
    asking.current?.abort();
    wait(false);
    show(undefined);
    box.current?.focus();
  };
  const change = (values: Values) => give({ ...given, ...values });
  const needs = draft?.state === 'clarify' && q ? draft.needs.filter((n) => q.inputs.some((i) => i.id === n.input && !heldBy(i, given))) : [];

  return (
    <div className="draft">
      <form className="draft-ask" onSubmit={submit}>
        <Field label="Ask in your own words" size="question">
          <Input ref={box} aria-label="Ask in your own words" maxLength={300} placeholder="Which firms invest at Seed?" value={text} onChange={(e) => write(e.target.value)} />
        </Field>
        <Button type="submit" disabled={busy || !text.trim()}>
          Draft question
        </Button>
      </form>
      {error && (
        <p className="explore-warning" role="alert">
          {error}
        </p>
      )}
      {draft && (
        <section className="draft-preview" aria-label="Draft" aria-live="polite">
          {q ? (
            <>
              <h2>{q.title}</h2>
              {needs.map((n) => (
                <div key={n.input} className="draft-need">
                  <p>
                    <strong>{q.inputs.find((i) => i.id === n.input)!.label}:</strong> {n.message}
                  </p>
                  {!!n.options?.length && (
                    <div className="draft-options">
                      {n.options.map((o) => (
                        <Button key={o.id} size="sm" onClick={() => change({ [n.input]: o.id })}>
                          {displayName(o)}
                          {n.options!.some((x) => x !== o && x.name === o.name) && <span className="muted">{o.id.split(':')[2]}</span>}
                        </Button>
                      ))}
                    </div>
                  )}
                </div>
              ))}
              <div className="explore-filters" role="group" aria-label="What the question needs">
                <QuestionInputs inputs={q.inputs} given={given} problems={filled.problems} change={change} />
              </div>
              {!!draft.assumptions?.length && (
                <>
                  <h3>How your words were read</h3>
                  <ul>
                    {draft.assumptions.map((a) => (
                      <li key={a}>{a}</li>
                    ))}
                  </ul>
                </>
              )}
              {filled.question && (
                <>
                  <h3>The query it sends</h3>
                  <pre className="draft-query mono" tabIndex={0} aria-label="Query of the draft">
                    {JSON.stringify(filled.question, null, 2)}
                  </pre>
                </>
              )}
              {(filled.changed || filled.error) && (
                <p className="explore-warning" role="alert">
                  {filled.changed ? 'This question has just changed. Draft it again.' : filled.error}
                </p>
              )}
            </>
          ) : (
            <>
              <p>{draft.state === 'proposed' || draft.template ? 'This question has just changed. Draft it again.' : draft.message}</p>
              {'try' in draft && draft.try.length > 0 && (
                <ul className="draft-try">
                  {draft.try.map((words) => (
                    <li key={words}>{words.includes('…') ? words : <Button size="sm" onClick={() => void read(words)}>{words}</Button>}</li>
                  ))}
                </ul>
              )}
            </>
          )}
          <div className="draft-actions">
            {q && (
              <Button
                variant="primary"
                disabled={!filled.question || busy}
                onClick={() => {
                  ask(q, given);
                  show(undefined);
                }}
              >
                Ask this
              </Button>
            )}
            <Button variant="ghost" onClick={cancel}>
              Cancel
            </Button>
          </div>
        </section>
      )}
    </div>
  );
}
