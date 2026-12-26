/** /workers and /workers/:id: the bots that write the graph, how far each is trusted, and what it wrote lately. */
import { Bot, ChevronLeft } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import { useParams } from 'react-router-dom';
import { ApiError, type Run, type WorkerDetail, type WorkerSummary } from '../api';
import { AddBot, BotActions, useBotSteward } from '../components/BotControls';
import { ErrorBox, SkelRows, Skel, workerPath } from '../components/bits';
import { Columns, HBars, Sparkline, type ColumnDatum } from '../components/charts';
import { SourceButton } from '../components/Source';
import { labelOf } from '../lib/facts';
import { dayText, edgeProps, relativeTime, sourceName, valueText } from '../lib/format';
import { useApi, useAsync, usePredicates, useTitle } from '../lib/hooks';
import { ButtonLink, DataTable, EmptyState, EntityChip, PageHeader, type DataColumn, type DataRow, type TableSort } from '../ui';
import { NotFound } from './NotFound';

const HOURS = 48;
const KINDS: Record<string, string> = {
  connector: 'Reads a source',
  spider: 'Follows links',
  parser: 'Reads text',
  enricher: 'Fills gaps',
  external: 'From outside',
};
const count = (n: number) => n.toLocaleString('en-US');
const botName = (w: Pick<WorkerSummary, 'kind' | 'source'>) => (w.kind === 'external' ? sourceName(w.source) : `${sourceName(w.source)} ${w.kind}`);

export function duration(s: number | null): string {
  if (s === null) return '—';
  if (s < 60) return `${s.toFixed(s < 10 ? 1 : 0)}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${Math.round(s % 60)}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

function RunStatus({ run, when }: { run: Pick<Run, 'status' | 'error' | 'started_at'>; when?: boolean }) {
  const label = run.status === 'ok' ? 'Done' : run.status === 'failed' ? 'Failed' : 'Running';
  return (
    <span className="run-status" data-status={run.status} title={run.error ?? undefined}>
      <i aria-hidden="true" />
      <span>{label}</span>
      {when && <span className="muted">{relativeTime(run.started_at)}</span>}
    </span>
  );
}

function Trust({ value }: { value: number }) {
  return (
    <span className="trust" title="When two bots disagree, the more trusted one is shown">
      <span className="track" aria-hidden="true">
        <i style={{ width: `${Math.round(value * 100)}%` }} />
      </span>
      <span className="num">{Math.round(value * 100)}%</span>
    </span>
  );
}

const hourLabel = (t: number) => new Date(t).toLocaleString('en-US', { weekday: 'short', hour: 'numeric' });
const columnsOf = (points: { t: number; n: number }[]): ColumnDatum[] => points.map((p) => ({ key: String(p.t), label: hourLabel(p.t), value: p.n }));

function Hours({ points }: { points: { t: number; n: number }[] }) {
  return <Columns data={columnsOf(points)} unit={(n) => (n === 1 ? 'fact' : 'facts')} over={`last ${HOURS} hours`} ticks={(i) => (i % 12 === 0 && points[i] ? hourLabel(points[i].t) : null)} />;
}

/** Facts written per hour by each bot. */
function useHourly() {
  const client = useApi();
  const start = useMemo(() => (Math.floor(Date.now() / 3600e3) - HOURS + 1) * 3600e3, []);
  const since = new Date(start).toISOString();
  const { data } = useAsync(`ts:claims:worker:${since}`, (signal) => client.timeseries({ metric: 'claims', by: 'worker', bucket: 'hour', since, signal }));
  return useMemo(() => {
    const by = new Map<string, number[]>();
    const all = Array.from({ length: HOURS }, (_, i) => ({ t: start + i * 3600e3, n: 0 }));
    for (const b of data?.buckets ?? []) {
      const i = Math.round((Date.parse(b.t) - start) / 3600e3);
      if (i < 0 || i >= HOURS) continue;
      const own = by.get(b.key) ?? Array.from({ length: HOURS }, () => 0);
      own[i]! += b.n;
      all[i]!.n += b.n;
      by.set(b.key, own);
    }
    return { by, all };
  }, [data, start]);
}

export function WorkersPage() {
  const client = useApi();
  useTitle('Bots');
  const steward = useBotSteward();
  const r = useAsync('workers', (signal) => client.workers({ signal }));
  const hourly = useHourly();
  const [sort, setSort] = useState<TableSort | null>({ id: 'day', order: 'desc' });

  const rows = useMemo(() => {
    const out: DataRow[] = (r.data ?? []).map((w) => ({
      id: w.id,
      entity: { id: w.id, kind: 'bot', name: botName(w) },
      values: { does: (w.kind === 'external' && w.description) || (KINDS[w.kind] ?? w.kind), trust: w.trust, day: w.claims_24h, total: w.claims_total, run: w.last_run?.started_at ?? null },
    }));
    const by = sort?.id ?? 'day';
    const keyOf = (x: DataRow) => (by === 'name' ? x.entity.name : x.values[by]) as string | number | null;
    const flip = sort?.order === 'asc' ? 1 : -1;
    return out.sort((a, b) => {
      const [x, y] = [keyOf(a), keyOf(b)];
      if (x === y) return a.id.localeCompare(b.id);
      if (x === null || y === null) return x === null ? 1 : -1;
      return (x < y ? -1 : 1) * flip;
    });
  }, [r.data, sort]);

  const columns = useMemo<DataColumn[]>(() => {
    const byId = new Map((r.data ?? []).map((w) => [w.id, w]));
    return [
      { id: 'does', label: 'What it does', type: 'text', width: 140 },
      { id: 'day', label: 'Written today', type: 'number', width: 140 },
      {
        id: 'hours',
        label: `Last ${HOURS} hours`,
        type: 'text',
        width: 150,
        sortable: false,
        render: ({ id }) => {
          const values = hourly.by.get(id) ?? [];
          return <Sparkline values={values} label={`${count(values.reduce((a, b) => a + b, 0))} facts in the last ${HOURS} hours`} />;
        },
      },
      { id: 'total', label: 'Facts now', type: 'number', width: 120 },
      { id: 'trust', label: 'Trust', type: 'number', width: 130, render: (row) => <Trust value={row.values.trust as number} /> },
      {
        id: 'run',
        label: 'Last run',
        type: 'text',
        width: 170,
        render: ({ id }) => {
          const w = byId.get(id);
          if (w && w.status !== 'active') return <span className="muted">{w.status === 'paused' ? 'Paused' : 'Turned off'}</span>;
          return w?.last_run ? <RunStatus run={w.last_run} when /> : null;
        },
      },
    ];
  }, [r.data, hourly]);

  return (
    <div className="table-page bots-page">
      <PageHeader title="Bots" count={r.data?.length} actions={steward && r.data && <AddBot bots={r.data} />} />
      {r.error ? (
        <div className="wrap bots-error">
          <ErrorBox error={r.error} />
        </div>
      ) : (
        <>
          {rows.length > 0 && <Hours points={hourly.all} />}
          <DataTable
            label="Bots"
            nameLabel="Bot"
            rows={rows}
            columns={columns}
            loading={!r.data}
            sort={sort}
            onSortChange={setSort}
            hrefOf={(row) => workerPath(row.id)}
            empty={
              <EmptyState title="No bots yet" icon={<Bot size={28} />} action={<ButtonLink to="/api">See the API</ButtonLink>}>
                Bots read public sources and add what they find.
              </EmptyState>
            }
          />
        </>
      )}
    </div>
  );
}

const RUN_COLS = [
  ['fetched', 'Read'],
  ['claims', 'Facts'],
  ['written', 'New'],
  ['minted', 'New entries'],
  ['matched', 'Matched'],
  ['review', 'To review'],
  ['rejected', 'Refused'],
] as const;
const COST_COLS = [
  ['api_calls', 'API calls'],
  ['cost_usd', 'Cost'],
] as const;

function RunsTable({ runs }: { runs: Run[] }) {
  const cols = [...RUN_COLS, ...COST_COLS].filter(([k]) => runs.some((r) => typeof r.stats[k] === 'number'));
  return (
    <div className="runs-scroll">
      <table className="runs-table">
        <thead>
          <tr>
            <th scope="col">Started</th>
            <th scope="col">Status</th>
            <th scope="col">Took</th>
            {cols.map(([k, label]) => (
              <th scope="col" key={k}>
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {runs.map((r) => (
            <tr key={r.id}>
              <th scope="row" title={`Run ${r.id}, ${r.kind}`}>
                {relativeTime(r.started_at)}
              </th>
              <td>
                <RunStatus run={r} />
              </td>
              <td>{r.status === 'running' ? '' : duration(r.duration_s)}</td>
              {cols.map(([k]) => {
                const n = r.stats[k];
                return <td key={k}>{typeof n === 'number' ? (k === 'cost_usd' ? `$${n.toFixed(2)}` : count(n)) : ''}</td>;
              })}
            </tr>
          ))}
        </tbody>
      </table>
      {runs.some((r) => r.error) && (
        <ul className="run-errors" aria-label="Errors">
          {runs
            .filter((r) => r.error)
            .slice(0, 5)
            .map((r) => (
              <li key={r.id}>
                <span className="muted">{relativeTime(r.started_at)}</span> {r.error}
              </li>
            ))}
        </ul>
      )}
    </div>
  );
}

function About({ w }: { w: WorkerDetail }) {
  const config = Object.keys(w.config ?? {}).length ? JSON.stringify(w.config) : null;
  const rows: [string, ReactNode][] = [
    ['Trust', <Trust value={w.trust} />],
    ['Status', w.status === 'active' ? 'On' : w.status === 'paused' ? 'Paused' : 'Turned off'],
    ['Last seen', w.last_seen_at ? relativeTime(w.last_seen_at) : 'Never'],
    ['Facts', count(w.claims_total)],
    ['Runs', `${count(w.runs_ok)} done, ${count(w.runs_failed)} failed`],
    ['Run by', w.owner],
    ['Since', dayText(w.created_at)],
    ['Id', <code>{w.id}</code>],
    ['Writes to', <code>{w.layers.join(', ')}</code>],
    ...(config ? [['Settings', <code>{config}</code>] as [string, ReactNode]] : []),
  ];
  return (
    <dl className="fact-list">
      {rows.map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>
            <span>{v}</span>
          </dd>
        </div>
      ))}
    </dl>
  );
}

function WorkerBody({ w }: { w: WorkerDetail }) {
  const preds = usePredicates();
  return (
    <>
      <header className="entry-head">
        <div className="entry-top">
          <span className="bot-pic">
            <Bot size={30} aria-hidden />
          </span>
          <div className="entry-title">
            <h1>{botName(w)}</h1>
            <p className={w.description ? undefined : 'muted'}>{w.description ?? KINDS[w.kind] ?? w.kind}</p>
          </div>
          <BotActions bot={w} />
        </div>
      </header>
      <div className="entry-body">
        <div className="entry-main">
          <section aria-label="Facts written">
            <Hours points={w.throughput.map((b) => ({ t: Date.parse(b.t), n: b.n }))} />
          </section>
          {w.runs.length > 0 && (
            <section aria-label="Runs">
              <div className="entry-section">
                <h2>Runs</h2>
              </div>
              <RunsTable runs={w.runs} />
            </section>
          )}
          <section aria-label="Latest facts">
            <div className="entry-section">
              <h2>Latest facts</h2>
            </div>
            {w.recent_facts.length === 0 ? (
              <p className="muted">Nothing yet.</p>
            ) : (
              <ul className="links bot-facts">
                {w.recent_facts.slice(0, 12).map((f, i) => (
                  <li key={`${f.subject.id}|${f.predicate}|${f.source_ref}|${i}`}>
                    <EntityChip entity={f.subject} size={24} />
                    <span className="muted">{labelOf(f.predicate, preds.byId)}</span>
                    {f.object ? <EntityChip entity={f.object} size={24} picture="own" /> : <span className="link-note bot-value">{valueText(f.value)}</span>}
                    {f.object && edgeProps(f.value) && <span className="link-note">{edgeProps(f.value)}</span>}
                    <SourceButton fact={f} />
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
        <aside className="entry-side">
          <section aria-label="About this bot">
            <About w={w} />
          </section>
          {w.predicates.length > 0 && (
            <section>
              <div className="entry-section">
                <h2>What it writes</h2>
              </div>
              <HBars label="Facts by field" rows={w.predicates.slice(0, 12).map((p) => ({ key: p.predicate, label: labelOf(p.predicate, preds.byId), value: p.n }))} />
            </section>
          )}
        </aside>
      </div>
    </>
  );
}

export function WorkerPage() {
  const { id = '' } = useParams();
  const client = useApi();
  const r = useAsync(`worker:${id}`, (signal) => client.worker(id, { signal }));
  useTitle(r.data ? botName(r.data) : 'Bot');
  if (r.error instanceof ApiError && r.error.status === 404) return <NotFound what="No bot has this address." />;
  return (
    <div className="entry-page bot-page">
      <ButtonLink to="/workers" variant="ghost" size="sm" className="bot-back" icon={<ChevronLeft size={16} />}>
        Bots
      </ButtonLink>
      {r.error && (
        <div className="wrap bots-error">
          <ErrorBox error={r.error} />
        </div>
      )}
      {!r.data && !r.error && (
        <div className="entry-head" aria-busy="true" aria-label="Loading">
          <Skel w="min(320px, 80%)" h={32} />
          <SkelRows n={6} />
        </div>
      )}
      {r.data && <WorkerBody w={r.data} />}
    </div>
  );
}
