/** What a change does to the graph, one line per fact: the old value struck out, the new one after it. */
import type { ReactNode } from 'react';
import type { EntityRef, FactState, NewRef, Predicate } from '../api';
import { labelOf } from '../lib/facts';
import { factWhen, formatText, isUrlLike, kindLabel, oneKind, valueText } from '../lib/format';
import { usePredicates } from '../lib/hooks';
import { EntityChip } from '../ui';

export interface ChangeLine {
  subject: EntityRef | NewRef;
  predicate: string;
  object: EntityRef | NewRef | null;
  before: FactState | null;
  after: FactState | null;
  /** Stands in front of the line, to choose it. */
  mark?: ReactNode;
}

const isNew = (e: EntityRef | NewRef): e is NewRef => 'new' in e;
const keyOf = (e: EntityRef | NewRef) => (isNew(e) ? `new:${e.new}` : e.id);

export function Thing({ entity }: { entity: EntityRef | NewRef }) {
  if (!isNew(entity)) return <EntityChip entity={entity} />;
  return (
    <span className="new-thing">
      {entity.name ?? oneKind(entity.kind)} <span className="muted">new {kindLabel(entity.kind, 1)}</span>
    </span>
  );
}

function plain(value: unknown): string {
  if (typeof value === 'object' && value !== null && !Array.isArray(value))
    return Object.values(value)
      .filter((v) => v !== null && v !== '')
      .map(String)
      .join(', ');
  const text = valueText(value);
  return isUrlLike(text) ? text.replace(/^https?:\/\//, '') : text;
}

/** The words of a fact beside what it links to: its details and dates. */
function words(state: FactState, line: ChangeLine, meta?: Predicate['meta']): string {
  const details = state.value === null || state.value === undefined ? '' : (formatText(meta, state.value) ?? plain(state.value));
  const when = line.object || state.valid_from ? factWhen({ predicate: line.predicate, valid_from: state.valid_from, valid_to: state.valid_to }).text : '';
  return [details, when].filter((t) => t && t !== '—').join(', ');
}

function Line({ line, label, meta }: { line: ChangeLine; label: string; meta?: Predicate['meta'] }) {
  const live = (s: FactState | null) => (s && !s.retract ? s : null);
  const before = live(line.before);
  const after = live(line.after);
  const [was, now] = [before && words(before, line, meta), after && words(after, line, meta)];
  return (
    <div className="change-line">
      {line.mark}
      <span className="muted">{label}</span>
      <span className="change-values">
        {line.object && (after ? <Thing entity={line.object} /> : <del>{('new' in line.object ? null : <Thing entity={line.object} />) ?? line.object.name}</del>)}
        {was && was !== now && <del>{was}</del>}
        {now && <span className={was === now ? 'muted' : undefined}>{now}</span>}
        {!after && !before && <del>{line.before && plain(line.before.value)}</del>}
      </span>
    </div>
  );
}

/** `about` is the entry the page is on; facts of anything else say whose they are. */
export function Changes({ lines, about }: { lines: ChangeLine[]; about?: string }) {
  const { byId } = usePredicates();
  const groups = new Map<string, ChangeLine[]>();
  for (const l of lines) groups.set(keyOf(l.subject), [...(groups.get(keyOf(l.subject)) ?? []), l]);
  return (
    <div className="changes">
      {[...groups].map(([key, own]) => {
        const subject = own[0]!.subject;
        // The name of a new thing is said by its heading.
        const naming = isNew(subject) ? own.find((l) => l.predicate === 'name') : undefined;
        const rest = isNew(subject) ? own.filter((l) => l.predicate !== 'name') : own;
        return (
          <div key={key} className="change-group">
            {key !== about && (
              <div className="change-subject">
                {naming?.mark}
                <Thing entity={subject} />
              </div>
            )}
            {rest.map((l, i) => (
              <Line key={i} line={l} label={labelOf(l.predicate, byId)} meta={byId.get(l.predicate)?.meta} />
            ))}
          </div>
        );
      })}
    </div>
  );
}
