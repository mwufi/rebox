/** The blocks of a view (CONTRACTS §26): each asks its question and draws the answer. */
import { useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { BlockAnswer, GraphAnswer, PageBlock, QueryRow } from '../api';
import { useSpaceTable } from '../crm/table';
import { cellKey, dayName, dayOf, graphOf, lanesOf, periodName, periods, tickName, timed, timeOf, useBlock, useNear } from '../lib/blocks';
import { displayName, kindLabel, plural, titled, valueText } from '../lib/format';
import { useApi, usePredicates } from '../lib/hooks';
import { fieldOf, toColumn, toRow, type Field } from '../lib/kindTable';
import { Markdown } from '../lib/markdown';
import { sentence } from '../lib/signin';
import { Button, DataTable, PrivateMark, cellPhrase, toast, type DataColumn, type DataRow } from '../ui';
import { Skel, entityPath } from './bits';
import { Columns, HBars } from './charts';
import { ExploreResults } from './ExploreResults';
import { GraphCanvas } from './GraphCanvas';
import '../styles/explore.css';

type Of<S extends PageBlock['show']> = Extract<PageBlock, { show: S }>;
interface Props<S extends PageBlock['show']> {
  block: Of<S>;
  answer: BlockAnswer;
}

const count = (n: number) => n.toLocaleString('en-US');
/** The server counts no further than this. */
const MOST = 10_000;
const matches = (n: number) => (n >= MOST ? `${count(MOST)}+` : count(n));

const Nothing = ({ children = 'Nothing yet.' }: { children?: ReactNode }) => <p className="block-none">{children}</p>;
const Rest = ({ children }: { children: ReactNode }) => <p className="block-rest">{children}</p>;

/** The columns a block names, and its rows as a table reads them. */
function useColumns(kind: string, block: { columns?: Of<'table'>['query']['columns'] }, rows: QueryRow[]): { fields: Field[]; columns: DataColumn[]; data: DataRow[] } {
  const { byId } = usePredicates();
  const space = useSpaceTable(kind);
  return useMemo(() => {
    const fields = (block.columns ?? []).flatMap((ref): Field[] => {
      if ('crm' in ref) return space.fields.filter((f) => 'crm' in f.ref && f.ref.crm === ref.crm && f.ref.space === ref.space);
      const p = byId.get(ref.predicate);
      return p && p.id !== 'name' ? [fieldOf(p, ref.dir ?? 'out', byId)] : [];
    });
    const shown = fields.map((f) => (f.type === 'date' && timed(rows, f.key) ? { ...f, type: 'relative-date' as const } : f));
    return { fields: shown, columns: shown.map((f) => ({ ...toColumn(f), editable: false, sortable: false })), data: rows.map((r) => toRow(shown, r)) };
  }, [block.columns, byId, space.fields, rows]);
}

function NumberBlock({ block, answer }: Props<'number'>) {
  const n = answer.count ?? 0;
  return (
    <p className="block-number">
      <b>{matches(n)}</b> {kindLabel(block.query.find, n)}
    </p>
  );
}

function TableBlock({ block, answer }: Props<'table'>) {
  const client = useApi();
  const [more, setMore] = useState<{ rows: QueryRow[]; next: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const first = answer.results ?? [];
  // The first page is asked for again as things change; what was loaded after it stays where it is.
  const rows = useMemo(() => {
    const top = new Set(first.map((r) => r.id));
    return more ? [...first, ...more.rows.filter((r) => !top.has(r.id))] : first;
  }, [first, more]);
  const { columns, data } = useColumns(block.query.find, block.query, rows);
  const next = more ? more.next : answer.next;
  const load = async () => {
    if (!next || busy) return;
    setBusy(true);
    try {
      const page = (await client.runBlock({ block, cursor: next })) as BlockAnswer;
      setMore((m) => ({ rows: [...(m?.rows ?? []), ...(page.results ?? [])], next: page.next ?? null }));
    } catch (err) {
      toast(sentence(err), { tone: 'error' });
    }
    setBusy(false);
  };
  if (rows.length === 0) return <Nothing />;
  return (
    <div className="block-table" style={{ '--rows': Math.min(rows.length, 12) } as CSSProperties}>
      <DataTable label={block.title ?? titled(kindLabel(block.query.find))} rows={data} columns={columns} total={answer.count} loading={busy} hasMore={Boolean(next)} onLoadMore={() => void load()} hrefOf={(r) => entityPath(r.id)} />
    </div>
  );
}

/** An entry with the rest of what was asked for on a line under its name. */
function EntryLine({ row, columns, skip }: { row: DataRow; columns: DataColumn[]; skip?: string }) {
  const words = columns.filter((c) => c.id !== skip).map((c) => cellPhrase(c, row.values[c.id])).filter(Boolean);
  return (
    <Link to={entityPath(row.id)} className="block-entry">
      <span className="block-entry-name">
        {displayName(row.entity)} <PrivateMark id={row.id} />
      </span>
      {words.length > 0 && <span className="block-entry-more">{words.join(' · ')}</span>}
    </Link>
  );
}

function BoardBlock({ block, answer }: Props<'board'>) {
  const { byId } = usePredicates();
  const rows = answer.results ?? [];
  const { columns, data } = useColumns(block.query.find, block.query, rows);
  const lanes = useMemo(() => lanesOf(rows, block.group, byId.get(block.group.predicate)), [rows, block.group, byId]);
  const byRow = useMemo(() => new Map(data.map((d) => [d.id, d])), [data]);
  if (rows.length === 0) return <Nothing />;
  return (
    <>
      <div className="block-board">
        {lanes.map((lane) => (
          <section key={lane.key} aria-label={lane.label}>
            <h3>
              {lane.entity ? <Link to={entityPath(lane.entity.id)}>{lane.label}</Link> : lane.label} <span className="muted">{count(lane.rows.length)}</span>
            </h3>
            <ul>
              {lane.rows.map((r) => (
                <li key={r.id}>
                  <EntryLine row={byRow.get(r.id)!} columns={columns} skip={cellKey(block.group)} />
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
      {(answer.count ?? 0) > rows.length && <Rest>Showing {count(rows.length)} of {matches(answer.count!)}</Rest>}
    </>
  );
}

function TimelineBlock({ block, answer }: Props<'timeline'>) {
  const rows = answer.results ?? [];
  const { columns, data } = useColumns(block.query.find, block.query, rows);
  const when = (r: QueryRow) => valueText(r.cells?.[block.date]?.items[0]?.value);
  const days = useMemo(() => {
    const out: { day: string; rows: { at: string; row: DataRow }[] }[] = [];
    rows.forEach((r, i) => {
      const at = when(r);
      if (!at) return;
      const day = dayOf(at);
      if (out.at(-1)?.day !== day) out.push({ day, rows: [] });
      out.at(-1)!.rows.push({ at, row: data[i]! });
    });
    return out;
  }, [rows, data]);
  if (days.length === 0) return <Nothing />;
  return (
    <>
      <div className="block-days">
        {days.map(({ day, rows: on }) => (
          <section key={day}>
            <h3>{dayName(day)}</h3>
            <ul>
              {on.map(({ at, row }) => (
                <li key={row.id}>
                  <time dateTime={at}>{timeOf(at)}</time>
                  <EntryLine row={row} columns={columns} skip={block.date} />
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
      {(answer.count ?? 0) > rows.length && <Rest>Showing the latest {count(rows.length)} of {matches(answer.count!)}</Rest>}
    </>
  );
}

function ChartBlock({ block, answer }: Props<'chart'>) {
  const groups = answer.groups ?? [];
  const { by } = block.group;
  const { find } = block.query;
  const label = block.title ?? titled(kindLabel(find));
  if (groups.length === 0) return <Nothing />;
  const hidden = (answer.group_count ?? groups.length) - groups.length;
  const rest = [hidden > 0 && `${count(hidden)} more not shown`, answer.ungrouped && `${count(answer.ungrouped)} ${kindLabel(find, answer.ungrouped)} with none`].filter(Boolean).join(' · ');
  const all = by ? periods(groups, by) : [];
  const step = Math.max(1, Math.ceil(all.length / 6));
  return (
    <>
      {by ? (
        <>
          <Columns
            data={all.map((p) => ({ key: p.from, label: periodName(p.from, by), value: p.n }))}
            unit={(n) => kindLabel(find, n)}
            over={all.length === 1 ? periodName(all[0]!.from, by) : `${tickName(all[0]!.from, by)} to ${tickName(all.at(-1)!.from, by)}`}
            ticks={(i) => (i % step === 0 ? tickName(all[i]!.from, by) : null)}
          />
          <ul className="sr-only" aria-label={label}>
            {all.filter((p) => p.n > 0).map((p) => (
              <li key={p.from}>
                {periodName(p.from, by)}: {p.n}
              </li>
            ))}
          </ul>
        </>
      ) : (
        <HBars label={label} rows={groups.map((g) => ({ key: g.entity?.id ?? valueText(g.value), label: g.entity ? displayName(g.entity) : valueText(g.value), value: g.n, to: g.entity && entityPath(g.entity.id) }))} />
      )}
      {rest && <Rest>{rest}</Rest>}
    </>
  );
}

const NONE: ReadonlySet<string> = new Set();
const UNCOVERED = { right: 0, bottom: 0 };

function GraphBlock({ block, answer }: { block: Of<'graph'>; answer: GraphAnswer }) {
  const navigate = useNavigate();
  const { byId } = usePredicates();
  // The same entries and links again are the same picture, which then stays as it was left.
  const last = useRef<{ mark: string; drawn: ReturnType<typeof graphOf> } | null>(null);
  const drawn = useMemo(() => {
    const now = graphOf(answer);
    const mark = JSON.stringify([now.graph.nodes.map((n) => [n.id, n.entity.name]), now.graph.links.map((l) => l.id), now.left]);
    if (last.current?.mark !== mark) last.current = { mark, drawn: now };
    return last.current.drawn;
  }, [answer]);
  if (drawn.graph.nodes.length === 0) return <Nothing />;
  return (
    <>
      <GraphCanvas inPage graph={drawn.graph} label={block.title ?? 'Graph'} opened={drawn.found} selected={null} busy={NONE} covered={UNCOVERED} preds={byId} onPick={(n) => navigate(entityPath(n.id))} />
      {(drawn.left > 0 || answer.next) && <Rest>{drawn.left > 0 ? `${count(drawn.left)} more not drawn` : `The first ${plural(answer.results.length, 'match', 'matches')}`}</Rest>}
    </>
  );
}

function ConnectionsBlock({ answer }: { answer: GraphAnswer }) {
  const { byId } = usePredicates();
  return <ExploreResults answer={answer} preset="" names={byId} />;
}

function Drawn({ block, answer }: { block: PageBlock; answer: BlockAnswer | GraphAnswer }) {
  switch (block.show) {
    case 'text':
      return null;
    case 'number':
      return <NumberBlock block={block} answer={answer as BlockAnswer} />;
    case 'table':
      return <TableBlock key={JSON.stringify(block.query)} block={block} answer={answer as BlockAnswer} />;
    case 'board':
      return <BoardBlock block={block} answer={answer as BlockAnswer} />;
    case 'timeline':
      return <TimelineBlock block={block} answer={answer as BlockAnswer} />;
    case 'chart':
      return <ChartBlock block={block} answer={answer as BlockAnswer} />;
    case 'graph':
      return <GraphBlock block={block} answer={answer as GraphAnswer} />;
    case 'connections':
      return <ConnectionsBlock answer={answer as GraphAnswer} />;
    default:
      return <Nothing>This version of Rebox cannot show this block.</Nothing>;
  }
}

/** How much of the page's six columns a block takes when it does not say. */
const spanOf = (b: PageBlock) => (b.width === 'full' ? 6 : b.width === 'half' ? 3 : b.show === 'number' ? 2 : 6);

export function BlockView({ block, turn, menu, onRetry }: { block: PageBlock; turn: number; menu?: ReactNode; onRetry: () => void }) {
  const box = useRef<HTMLElement>(null);
  const { answer, error } = useBlock(block, turn, useNear(box));
  return (
    <section ref={box} className="block" data-show={block.show} data-span={spanOf(block)} aria-busy={(block.show !== 'text' && !answer && !error) || undefined}>
      {(block.title || menu) && (
        <header className="block-head">
          {block.title && <h2>{block.title}</h2>}
          {menu}
        </header>
      )}
      {block.note && <p className="block-note">{block.note}</p>}
      {block.show === 'text' ? (
        <div className="block-text">
          <Markdown source={block.text} />
        </div>
      ) : error ? (
        <div className="block-error" role="alert">
          <p>{sentence(error)}</p>
          <Button size="sm" onClick={onRetry}>
            Try again
          </Button>
        </div>
      ) : answer ? (
        <Drawn block={block} answer={answer} />
      ) : (
        <Skel h={block.show === 'number' ? 44 : 120} />
      )}
    </section>
  );
}
