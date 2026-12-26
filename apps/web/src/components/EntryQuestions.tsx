/** The installed questions that belong on an entry's page, asked about that entry. */
import { useMemo, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { EntityView, GraphAnswer, GraphMatch, QuestionInput } from '../api';
import { useNear } from '../lib/blocks';
import type { Values } from '../lib/explore';
import { displayName } from '../lib/format';
import { useApi, useAsync, usePredicates } from '../lib/hooks';
import { askLink, heldBy, useFilled, type InstalledQuestion } from '../lib/questions';
import { Avatar, PrivateMark } from '../ui';
import { entityPath } from './bits';
import { overlapDates, whyMatched } from './ExploreResults';
import { QuestionInputs } from './QuestionInputs';

const SHOWN = 4;

/** Where two entries overlapped, and when. */
function overlapText(m: GraphMatch, now: string) {
  const org = m.facts[0]?.object;
  return [org && displayName(org), overlapDates(m, now)].filter(Boolean).join(' · ');
}

/** The first few entries of an answer, each once, with why it is there. The most recent overlap comes first. */
export function AnswerPreview({ answer }: { answer: GraphAnswer }) {
  const { byId } = usePredicates();
  const matches = [...answer.results];
  if (answer.op === 'overlap') matches.sort((a, b) => b.overlap!.to.localeCompare(a.overlap!.to) || b.overlap!.from.localeCompare(a.overlap!.from));
  const first = matches.filter((m, i) => matches.findIndex((other) => other.entity.id === m.entity.id) === i).slice(0, SHOWN);
  return (
    <>
      {first.map((m) => (
        <Link key={m.entity.id} to={entityPath(m.entity.id)} className="connection-preview">
          <Avatar entity={m.entity} size={30} />
          <span>
            <strong>
              {displayName(m.entity)} <PrivateMark id={m.entity.id} />
            </strong>
            <span>{m.overlap ? overlapText(m, answer.as_of) : whyMatched(answer, m, byId)}</span>
          </span>
        </Link>
      ))}
    </>
  );
}

function Section({ title, href, children }: { title: string; href: string; children: ReactNode }) {
  return (
    <section className="entry-connections entry-question" aria-label={title}>
      <div className="entry-section">
        <h2>{title}</h2>
        <Link to={href}>See all</Link>
      </div>
      {children}
    </section>
  );
}

const hasDefault = (i: QuestionInput) => 'default' in i && i.default !== undefined;

/** Whether the file itself leaves entries out, by a condition or by dates. */
const narrows = ({ question }: InstalledQuestion) => {
  const asked = question as { where?: unknown[]; from?: { where?: unknown[] }; during?: unknown };
  return !!(asked.where?.length || asked.from?.where?.length || asked.during);
};

/** What an answer is limited to that the title of its section does not say. */
function Limits({ question: q, defaults }: { question: InstalledQuestion; defaults: QuestionInput[] }) {
  const named = defaults.map((i) => {
    const value = heldBy(i, {});
    return `${i.label}: ${(i.type === 'choice' && i.options.find((o) => o.value === value)?.label) || value}`;
  });
  const whole = narrows(q) && q.profile!.title && q.profile!.title !== q.title;
  return (
    <>
      {whole && <p className="entry-question-limits">{q.title}</p>}
      {named.length > 0 && <p className="entry-question-limits">{named.join(' · ')}</p>}
    </>
  );
}

function EntryQuestion({ question: q, id, instead }: { question: InstalledQuestion; id: string; instead?: ReactNode }) {
  const client = useApi();
  const at = useRef<HTMLDivElement>(null);
  const near = useNear(at);
  const [chosen, choose] = useState<Values>({});
  const about = q.profile!.input;
  const given = useMemo(() => ({ ...chosen, [about]: id }), [chosen, about, id]);
  // What has a default is changed in the explorer. Here it is only named.
  const others = q.inputs.filter((i) => i.id !== about);
  const open = others.filter((i) => !hasDefault(i));
  const { question, hint, problems, error } = useFilled(near ? q : undefined, given);
  const { data, error: failed } = useAsync(question ? `preview:${JSON.stringify(question)}` : null, (signal) => client.graph(question!, { signal }));
  const problem = error ?? failed?.message;
  const none = data && data.results.length === 0;
  const title = q.profile!.title ?? q.title;
  const said = open.length > 0 || problem || (data && (!none || data.truncated));
  return (
    <div ref={at}>
      {said ? (
        <Section title={title} href={askLink(q, given)}>
          <Limits question={q} defaults={others.filter(hasDefault)} />
          {open.length > 0 && (
            <div className="entry-question-inputs">
              <QuestionInputs inputs={open} given={given} problems={problems} change={(values) => choose((c) => ({ ...c, ...values }))} />
            </div>
          )}
          {problem ? (
            <p className="muted small" role="alert">
              Could not answer this: {problem}
            </p>
          ) : (
            !hint &&
            data && (
              <>
                <AnswerPreview answer={data} />
                {data.truncated ? <p className="muted small">Only part of the graph was searched, so there may be more.</p> : none && <p className="muted small">No matches.</p>}
              </>
            )
          )}
        </Section>
      ) : (
        none && instead
      )}
    </div>
  );
}

export const onPageOf = (questions: readonly InstalledQuestion[] | undefined, kind: string) =>
  (questions ?? []).filter((q) => !q.issues?.length && q.inputs.some((i) => i.id === q.profile?.input && i.type === 'entry' && i.kinds.includes(kind)));

/** `instead` is what a question leaves its room to when it has no answer. */
export function EntryQuestions({ view, questions, instead }: { view: EntityView; questions: InstalledQuestion[]; instead: (q: InstalledQuestion) => ReactNode }) {
  return (
    <>
      {questions.map((q) => (
        <EntryQuestion key={`${view.id} ${q.template}.${q.id}`} question={q} id={view.id} instead={instead(q)} />
      ))}
    </>
  );
}
