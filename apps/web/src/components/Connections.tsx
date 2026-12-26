/** The entries this one is tied to by one kind of link, a few at first. */
import { Table2 } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import type { EntityRef, Fact } from '../api';
import { spaceOfLayer } from '../lib/audience';
import { compareEdges, periodOf, tieText, type FactGroup, type PredicateIndex, type TieGroup } from '../lib/facts';
import { edgeProps, factWhen, shortDate } from '../lib/format';
import { useApi } from '../lib/hooks';
import { encodeRow } from '../lib/queryState';
import { Button, EntityChip, IconButton } from '../ui';
import { AddButton, EditButton } from './Editing';
import { SourceButton } from './Source';

const PREVIEW = 8;
/** Shows a group in full rather than hiding the last one or two. */
const shownOf = (total: number) => (total <= PREVIEW + 2 ? total : PREVIEW);
/** Links fetched per click when a group has more than the entry carried. */
const PAGE = 100;

/** Links that last. For any other, such as writing a book, an open end only means that a date was given. */
const LASTING = new Set(['worked_at', 'ceo_of', 'based_in', 'member_of', 'studied_at', 'knows']);
const whenText = (f: Fact) => {
  const when = factWhen(f);
  if (!when.current) return when.text;
  return `${LASTING.has(f.predicate) ? 'Since ' : ''}${shortDate(f.valid_from)}`;
};

function Row({ entity, facts, note, when, edit, source }: { entity: EntityRef; facts: Fact[]; note?: string; when?: string; edit: ReactNode; source: ReactNode }) {
  // A link that is also known to everyone is not a private one.
  const spaces = facts.map((f) => spaceOfLayer(f.layer));
  return (
    <li data-space={(spaces.every(Boolean) && spaces[0]) || undefined}>
      <EntityChip entity={entity} size={28} />
      {note && <span className="link-note">{note}</span>}
      {when && <span className="link-when">{when}</span>}
      {edit}
      {source}
    </li>
  );
}

/** Entries of one kind, each once, with every way they are tied to this one. */
export function TiedList({ group }: { group: TieGroup }) {
  const total = new Set(group.ties.map((t) => t.entity.id)).size;
  return (
    <section aria-label={group.label}>
      <div className="entry-section">
        <h2>{group.label}</h2>
        {total > 1 && <span className="count">{total}</span>}
      </div>
      <ul className="links">
        {group.ties.map((tie) => {
          const [first, ...rest] = tie.facts;
          const dated = tie.facts.find((f) => whenText(f.fact));
          return (
            <Row key={`${tie.entity.id}|${periodOf(first!.fact)}`} entity={tie.entity} facts={tie.facts.map((f) => f.fact)} note={tieText(tie)} when={dated && whenText(dated.fact)} edit={!rest.length && <EditButton fact={first!.fact} />} source={<SourceButton {...first!} label={rest.length ? first!.label : undefined} also={rest} />} />
          );
        })}
      </ul>
    </section>
  );
}

export function EdgeGroup({ group, side, entityId, entity, preds }: { group: FactGroup; side: 'object' | 'subject'; entityId: string; entity?: EntityRef; preds?: PredicateIndex }) {
  const client = useApi();
  const navigate = useNavigate();
  const [all, setAll] = useState(false);
  const [more, setMore] = useState<{ facts: Fact[]; next: string | null; started: boolean }>({ facts: [], next: null, started: false });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setAll(false);
    setMore({ facts: [], next: null, started: false });
    setError(null);
  }, [entityId, group.predicate, group.facts[0]]);

  const otherOf = (f: Fact) => (side === 'object' ? f.object! : f.subject);
  const loaded = (() => {
    const id = (f: Fact) => `${otherOf(f).id}|${periodOf(f)}`;
    const seen = new Set(group.facts.map(id));
    const extra = more.facts.filter((f) => !seen.has(id(f)) && (seen.add(id(f)), true));
    return extra.length ? [...group.facts, ...extra].sort((a, b) => compareEdges(a, b, side)) : group.facts;
  })();
  const total = Math.max(group.total, loaded.length);
  const remaining = total - loaded.length;
  const preview = shownOf(total);
  const facts = all ? loaded : loaded.slice(0, preview);
  const plus = group.capped ? '+' : '';

  const loadMore = async () => {
    setLoading(true);
    setError(null);
    try {
      // The first page starts from the beginning: the entry's own first links are in it again.
      const page = await client.edges(entityId, {
        predicate: group.predicate,
        dir: side === 'object' ? 'out' : 'in',
        limit: more.started ? PAGE : group.facts.length + PAGE,
        cursor: more.started ? more.next : null,
      });
      setMore((m) => ({ facts: [...m.facts, ...page.edges], next: page.next, started: true }));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };
  const canFetch = (remaining > 0 || group.capped) && (!more.started || more.next !== null);
  const kinds = new Set(group.facts.map((f) => otherOf(f).kind));
  const table =
    total > PREVIEW && kinds.size === 1 && preds?.get(group.predicate)?.meta.filterable
      ? `/t/${encodeURIComponent([...kinds][0]!)}?${new URLSearchParams({ w: encodeRow({ type: 'edge', predicate: group.predicate, dir: side === 'object' ? 'in' : 'out', to: entityId, from: '', until: '' }) })}`
      : null;

  return (
    <section className="edge-group" aria-label={group.label} data-predicate={group.predicate}>
      <div className="entry-section">
        <h2>{group.label}</h2>
        {total > 1 && (
          <span className="count">
            {total.toLocaleString('en-US')}
            {plus}
          </span>
        )}
        {side === 'object' && entity && <AddButton entity={entity} predicate={group.predicate} />}
        {table && <IconButton size="sm" label="Open as a table" icon={<Table2 size={15} />} onClick={() => navigate(table)} />}
      </div>
      <ul className="links">
        {facts.map((f) => {
          const other = otherOf(f);
          return <Row key={`${other.id}|${periodOf(f)}`} entity={other} facts={[f]} note={edgeProps(f.value)} when={whenText(f)} edit={<EditButton fact={f} />} source={<SourceButton fact={f} />} />;
        })}
      </ul>
      {error && <p className="empty">Could not load more: {error}</p>}
      {!all && total > preview && (
        <Button
          variant="ghost"
          size="sm"
          className="more-btn"
          onClick={() => {
            setAll(true);
            if (canFetch) void loadMore();
          }}
        >
          {`${(total - preview).toLocaleString('en-US')}${plus} more`}
        </Button>
      )}
      {all && canFetch && (
        <Button variant="ghost" size="sm" className="more-btn" disabled={loading} onClick={loadMore}>
          {loading ? 'Loading…' : remaining > 0 ? `${remaining.toLocaleString('en-US')}${plus} more` : 'More'}
        </Button>
      )}
      {all && !canFetch && total > preview && (
        <Button variant="ghost" size="sm" className="more-btn" onClick={() => setAll(false)}>
          Show fewer
        </Button>
      )}
    </section>
  );
}
