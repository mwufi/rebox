import { Fragment, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { EntityRef, Fact, GraphAnswer, GraphMatch, Predicate } from '../api';
import { AddToWorkspace } from '../crm';
import { graphLink } from '../lib/explore';
import { dateRange, dayText, displayName, edgeProps, factWhen, kindLabel, plural, shortDate, titled, valueText } from '../lib/format';
import { useSession } from '../lib/session';
import { useMedia } from '../lib/useMedia';
import { Avatar, Button, Checkbox, PrivateMark } from '../ui';
import { entityPath, KindTag } from './bits';
import { SaveMany, SaveToList } from './SaveToList';
import { SourceButton } from './Source';

type Labels = ReadonlyMap<string, Predicate>;
const labelOf = (f: Fact, names: Labels) => names.get(f.predicate)?.meta.label ?? titled(f.predicate.replaceAll('_', ' '));
const job = (m: GraphMatch) => m.facts.find((f) => f.predicate === 'worked_at');
const company = (m: GraphMatch) => m.facts.find((f) => f.predicate === 'founded')?.object;
const name = (e: EntityRef | null | undefined) => (e ? displayName(e) : '');
const others = (m: GraphMatch) => [
  ...new Set(
    m.facts
      .flatMap((f) => [f.subject, f.object])
      .filter((e) => e && e.id !== m.entity.id)
      .map(name),
  ),
];
const related = (m: GraphMatch) => [...new Set((m.context ?? []).map((f) => (f.object ? name(f.subject.id === m.entity.id ? f.object : f.subject) : valueText(f.value))))];
const percent = (s: number) => `${Math.round(s * 100)}%`;
/** When both were there. `now` is when the question was answered, which ends an overlap that goes on. */
export const overlapDates = (m: GraphMatch, now: string) => {
  if (!m.overlap) return '';
  const { from, to } = m.overlap;
  if (to === now && m.facts.every((f) => !f.valid_to)) return `Since ${shortDate(from)}`;
  if (from.slice(0, 4) === to.slice(0, 4) && from.slice(5, 10) === '01-01' && to.slice(5, 10) === '12-31') return from.slice(0, 4);
  return dateRange(from, to);
};
function sharedNames(m: GraphMatch) {
  const features = m.facts.filter((_, i) => i % 2 === 1).map((f) => name(f.subject.id === m.entity.id ? f.object : f.subject));
  return [...new Set(features)].join(', ');
}
function pathSteps(m: GraphMatch) {
  const steps = [m.entity];
  for (const f of [...m.facts].reverse()) steps.unshift(f.subject.id === steps[0]!.id ? f.object! : f.subject);
  return steps;
}
/** The arrow before step `i` of a path, which points the way the link itself goes. */
const arrow = (m: GraphMatch, steps: EntityRef[], i: number) => (m.facts[i - 1]!.subject.id === steps[i - 1]!.id ? ' → ' : ' ← ');
function through(m: GraphMatch) {
  const steps = pathSteps(m);
  return steps.slice(1, -1).map((e, i) => (i ? arrow(m, steps, i + 1) : '') + name(e)).join('') || 'Direct';
}
const title = (m: GraphMatch) => (m.related ? `${name(m.related)} & ${name(m.entity)}` : name(m.entity));

function columns(a: GraphAnswer, preset: string, names: Labels): [string, string, (m: GraphMatch) => [string, string]] {
  switch (a.op) {
    case 'overlap':
      return ['Shared entry', 'Overlap', (m) => [name(m.facts[0]?.object), overlapDates(m, a.as_of)]];
    case 'similar':
      return ['Shared connections', 'Similarity', (m) => [sharedNames(m), percent(m.score!)]];
    case 'shared':
      return ['Relationship', 'Type', (m) => [[...new Set(m.facts.map((f) => labelOf(f, names)))].join(' · '), titled(kindLabel(m.entity.kind, 1))]];
    case 'monitor':
      return ['Linked to', 'Event date', (m) => [name(m.facts[0]?.object), dayText(m.event_at!)]];
    case 'path':
      return ['Through', 'Distance', (m) => [through(m), plural(m.facts.length, 'link')]];
    case 'discover':
      if (preset === 'founders')
        return ['Previous role', 'Founded', (m) => [[edgeProps(job(m)?.value), name(job(m)?.object)].filter(Boolean).join(' · '), name(company(m))]];
      if (preset === 'investors')
        return [
          'Investment',
          'Type',
          (m) => {
            const f = m.facts.find((f) => ['led', 'took_part_in', 'invested_in'].includes(f.predicate));
            return [f ? `${labelOf(f, names)} ${name(f.object)}` : '', titled(kindLabel(m.entity.kind, 1))];
          },
        ];
      if (preset === 'themes' && a.results[0]?.entity.kind === 'author') {
        return ['Work', 'Theme', (m) => [name(m.facts[0]?.subject), name(m.facts[0]?.object)]];
      }
      if ((preset === 'themes' || preset === 'authors') && a.results.some((m) => m.context?.length)) {
        return [
          preset === 'themes' ? 'Author' : 'Themes',
          'Type',
          (m) => [
            m.context?.map((f) => name(f.subject.id === m.entity.id ? f.object : f.subject)).join(', ') || '—',
            titled(kindLabel(m.entity.kind, 1)),
          ],
        ];
      }
      if (preset === 'custom' && a.results.some((m) => m.context?.length)) {
        return ['Related', 'Type', (m) => [related(m).join(', ') || others(m).slice(0, 2).join(', ') || '—', titled(kindLabel(m.entity.kind, 1))]];
      }
      return [
        preset === 'themes' ? 'Theme' : preset === 'authors' ? 'Author' : 'Matched on',
        'Type',
        (m) => [others(m).slice(0, 2).join(', ') || m.reasons?.join(' · ') || '—', titled(kindLabel(m.entity.kind, 1))],
      ];
  }
}

/** In a few words, why an entry is in an answer. */
export const whyMatched = (a: GraphAnswer, m: GraphMatch, names: Labels) => columns(a, 'custom', names)[2](m)[0];

function Entry({ entity }: { entity: EntityRef }) {
  return (
    <Link to={entityPath(entity.id)}>
      {name(entity)}
      <PrivateMark id={entity.id} />
    </Link>
  );
}

export function Proof({ fact: f, names }: { fact: Fact; names: Labels }) {
  const when = factWhen(f);
  const context = [f.object && edgeProps(f.value), when.current ? `${when.text} present` : when.text]
    .filter(Boolean)
    .map((text) => String(text).replace(/([A-Z][a-z]{2}) (\d{4})/g, '$1\u00a0$2'))
    .join(' · ');
  return (
    <li>
      <div className="proof-fact">
        <Entry entity={f.subject} /> <span>{f.object ? labelOf(f, names).toLowerCase() : `· ${labelOf(f, names)}`}</span>{' '}
        {f.object ? <Entry entity={f.object} /> : <strong>{valueText(f.value)}</strong>}
      </div>
      <div className="proof-detail">
        <span>{context}</span>
        <SourceButton fact={f} />
      </div>
    </li>
  );
}

/** The path is shown in walk order, and each arrow points the way its link goes. */
function Trail({ match }: { match: GraphMatch }) {
  const steps = pathSteps(match);
  return (
    <div className="proof-trail">
      {steps.map((entity, i) => (
        <Fragment key={i}>
          {i > 0 && <span>{arrow(match, steps, i)}</span>}
          <Entry entity={entity} />
        </Fragment>
      ))}
    </div>
  );
}

function Detail({ match: m, answer: { op, as_of }, names }: { match: GraphMatch; answer: GraphAnswer; names: Labels }) {
  const { lens } = useSession();
  const { entity } = m;
  return (
    <aside className="explore-detail" aria-label="Match details">
      <KindTag kind={entity.kind} />
      <h2>
        <Entry entity={entity} />
      </h2>
      {m.overlap && (
        <p>
          Overlapped with <Entry entity={m.related!} /> at <Entry entity={m.facts[0]!.object!} /> · {overlapDates(m, as_of)}
        </p>
      )}
      {m.score !== undefined && (
        <p>
          {percent(m.score)} similarity · {plural(m.shared!, 'shared connection')}. Based on shared links divided by all distinct links of both
          entries.
        </p>
      )}
      {m.event_at && (
        <p>
          Event on {dayText(m.event_at)} · Reported on {dayText(m.noticed_at!)}
        </p>
      )}
      {op === 'path' && <Trail match={m} />}
      <div className="proof-actions">
        {lens === 'me' && <SaveToList key={entity.id} entity={entity} />}
        <AddToWorkspace key={entity.id} entity={entity} />
      </div>
      {!!m.facts.length && (
        <>
          <h3>{op === 'path' ? plural(m.facts.length, 'link') : 'Why this matched'}</h3>
          <ol className="proof-list">
            {m.facts.map((f, i) => (
              <Proof key={i} fact={f} names={names} />
            ))}
          </ol>
          {(m.shared ?? 0) > 4 && <p>Showing four shared connections.</p>}
        </>
      )}
      {!!m.context?.length && (
        <>
          <h3>Related facts</h3>
          <ol className="proof-list">
            {m.context.map((f, i) => (
              <Proof key={i} fact={f} names={names} />
            ))}
          </ol>
        </>
      )}
      {!m.facts.length && m.reasons?.map((reason, i) => <p key={i}>{reason}</p>)}
      <div className="proof-links">
        {op !== 'path' && <Link to={graphLink('path', { from: entity.id })}>Find a path</Link>}
        {op !== 'similar' && <Link to={graphLink('similar', { from: entity.id })}>Find similar</Link>}
        {op !== 'shared' && <Link to={graphLink('shared', { from: entity.id })}>Compare</Link>}
      </div>
    </aside>
  );
}

export function ExploreResults({
  answer: a,
  preset,
  names,
  actions,
  loadMore,
}: {
  answer: GraphAnswer;
  preset: string;
  names: Labels;
  actions?: ReactNode;
  loadMore?: ReactNode;
}) {
  const { card, lens } = useSession();
  const [index, setIndex] = useState<number | null>(null);
  const [chosen, select] = useState(new Set<string>());
  const narrow = useMedia('(max-width: 1170px)');
  const { results, op } = a;
  const ids = new Set(results.map((r) => r.entity.id));
  const selected = new Set([...chosen].filter((id) => ids.has(id)));
  const canSelect = lens === 'me' && card?.you.role === 'user' && !['overlap', 'path'].includes(op);
  const [second, third, cells] = columns(a, preset, names);
  const pair = op === 'overlap' && new Set(results.map((m) => m.facts[0]?.object?.id)).size === 1;
  const collapsible = narrow && results.length > 1;
  const active = index !== null && results[index] ? index : collapsible ? -1 : 0;
  const item = results[active] ?? results[0];
  const detail = item && <Detail match={item} answer={a} names={names} />;
  const count = a.next || a.truncated ? `${results.length}+ results` : plural(results.length, op === 'path' ? 'path' : 'result');
  return (
    <>
      <div className="explore-summary">
        <strong role="status">{count}</strong>
        {selected.size > 0 && canSelect && (
          <>
            <span>{selected.size} selected</span>
            <SaveMany inline ids={selected} onDone={() => select(new Set())} />
            <Button size="sm" variant="ghost" onClick={() => select(new Set())}>
              Clear
            </Button>
          </>
        )}
        {actions}
      </div>
      {a.truncated && <p className="explore-warning">This search reached its limit. Narrow the filters to check the remaining entries.</p>}
      {!!a.unknown_dates && <p className="explore-warning">Excluded {plural(a.unknown_dates, 'link')} with no known dates.</p>}
      {item ? (
        <div className={`explore-layout${canSelect ? ' checkable' : ''}`}>
          <div className="explore-rows" role="group" aria-label="Graph results">
            <div className="explore-head">
              {canSelect && (
                <Checkbox
                  checked={selected.size === ids.size || (selected.size > 0 ? 'some' : false)}
                  label="Select all results"
                  onChange={(on) => select(on ? ids : new Set())}
                />
              )}
              <div className="explore-cols">
                <span>{pair ? 'Name' : op === 'overlap' ? 'Pair' : 'Name'}</span>
                <span>{pair ? (item.facts[0]?.predicate === 'worked_at' ? 'Worked with' : 'Overlapped with') : second}</span>
                <span>{third}</span>
              </div>
            </div>
            {results.map((m, i) => {
              const [mid, three] = cells(m);
              const two = pair ? name(m.related) : mid;
              return (
                <Fragment key={`${m.entity.id}:${i}`}>
                  <div className="explore-row" data-active={active === i || undefined}>
                    {canSelect && (
                      <Checkbox
                        checked={selected.has(m.entity.id)}
                        label={`Select ${name(m.entity)}`}
                        onChange={(on) => {
                          const next = new Set(selected);
                          if (on) next.add(m.entity.id);
                          else next.delete(m.entity.id);
                          select(next);
                        }}
                      />
                    )}
                    <button
                      type="button"
                      className="explore-cols"
                      onClick={() => setIndex(collapsible && active === i ? null : i)}
                      aria-pressed={collapsible ? undefined : active === i}
                      aria-expanded={collapsible ? active === i : undefined}
                    >
                      <span className="explore-name" title={title(m)}>
                        <Avatar entity={m.entity} size={26} />
                        <span>{pair ? name(m.entity) : title(m)}</span>
                        <PrivateMark id={m.entity.id} />
                      </span>
                      <span title={two}>{two}</span>
                      <span title={three}>{three}</span>
                    </button>
                  </div>
                  {narrow && i === active && detail}
                </Fragment>
              );
            })}
            {loadMore}
          </div>
          {!narrow && detail}
        </div>
      ) : (
        <p className="explore-empty">
          {op === 'monitor'
            ? 'No matching changes in this period.'
            : op === 'path'
              ? 'No connecting path found within these limits.'
              : 'No matches. Try a broader filter.'}
        </p>
      )}
    </>
  );
}
