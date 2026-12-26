/** /api: the endpoints programs read this graph through, with examples that work on it. */
import { ChevronRight, Play } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { Client } from '../api';
import { CopyButton } from '../components/bits';
import { useApi, useAsync, useTitle } from '../lib/hooks';
import { useKinds, useSession } from '../lib/session';
import { Button, PageHeader } from '../ui';

/** An entry and a kind of this graph, so the examples find something. */
export interface Example {
  id: string;
  kind: string;
  word: string;
}

interface Endpoint {
  method: 'GET' | 'POST';
  path: string;
  /** What it is for, in a few words. */
  title: string;
  more: string;
  /** Whose token it needs. */
  needs?: 'steward' | 'bot';
  /** The example's path, when it differs from `path`. */
  try?: (x: Example) => string;
  body?: (x: Example) => unknown;
}

const enc = encodeURIComponent;

export const ENDPOINTS: { title: string; list: Endpoint[] }[] = [
  {
    title: 'Read',
    list: [
      { method: 'GET', path: '/v0/search', title: 'Find entries by name', more: 'Takes q, kind and limit. Close spellings match too.', try: (x) => `/v0/search?q=${enc(x.word)}&kind=${enc(x.kind)}&limit=5` },
      {
        method: 'POST',
        path: '/v0/query',
        title: 'Filter, sort and count entries',
        more: 'Every filter must match. Columns add fields to each row, and next is the cursor of the following page.',
        body: (x) => ({ find: x.kind, where: [{ name: x.word }], columns: [{ predicate: 'description' }], count: true, limit: 20 }),
      },
      {
        method: 'POST',
        path: '/v0/graph',
        title: 'Explore connections',
        more: 'Choose shared, overlap, path, similar, discover or monitor. Results include the facts that connect them. Open Explore to edit and save a query.',
        body: (x) => ({ op: 'similar', from: x.id, limit: 10 }),
      },
      {
        method: 'POST',
        path: '/v0/evidence',
        title: 'Compare sources for a fact',
        more: 'See which source won, which agree, and which differ. Include the object for a link and the value for a repeated period or a field with several values.',
        body: (x) => ({ subject: x.id, predicate: 'name' }),
      },
      {
        method: 'POST',
        path: '/v0/resolve',
        title: 'Check identity across sources',
        more: 'Supply keys such as an email or domain. A name alone can suggest matches for review.',
        body: (x) => ({ kind: x.kind, name: x.word }),
      },
      {
        method: 'GET',
        path: '/v0/entities/:id',
        title: 'One entry with its facts and links',
        more: 'Each fact names its source. Links come 12 per field, with the totals beside them. The id of a merged entry answers with the entry it became.',
        try: (x) => `/v0/entities/${enc(x.id)}`,
      },
      { method: 'GET', path: '/v0/entities/:id/edges', title: 'All links of an entry', more: 'Takes predicate, dir (out or in), limit and cursor.', try: (x) => `/v0/entities/${enc(x.id)}/edges?limit=20` },
      { method: 'GET', path: '/v0/entities/:id/timeline', title: 'What happened to an entry', more: 'Newest first, with the sources of each event.', try: (x) => `/v0/entities/${enc(x.id)}/timeline?limit=20` },
      { method: 'GET', path: '/v0/entities/:id/history', title: 'Who changed an entry', more: 'Every change by a person or a bot, newest first.', try: (x) => `/v0/entities/${enc(x.id)}/history` },
      { method: 'GET', path: '/v0/entities', title: 'Names for a list of ids', more: 'Up to 200 ids, separated by commas.', try: (x) => `/v0/entities?ids=${enc(x.id)}` },
      { method: 'GET', path: '/v0/predicates', title: 'The fields this graph has', more: 'Which kinds each field belongs to, and what it holds or links to.' },
      { method: 'GET', path: '/v0/server', title: 'What this graph is', more: 'Its name, its kinds, who may write, and what your token may do.' },
      { method: 'GET', path: '/v0/stats', title: 'How much is in it', more: 'Entries by kind, and facts by where they are kept.' },
      { method: 'GET', path: '/v0/changes', title: 'Everything that changes, in order', more: 'Ask again with after set to the last next to follow along.', try: () => '/v0/changes?after=0&limit=20' },
      { method: 'GET', path: '/v0/live', title: 'Changes as they happen', more: 'A stream of server-sent events. Send the last cursor as after to go on where you were.' },
    ],
  },
  {
    title: 'Write',
    list: [
      {
        method: 'POST',
        path: '/v0/sync',
        title: 'Keep your own entries up to date',
        more: 'For an app key from Settings, Apps. You name each entry with a key of your own; sending the same again changes nothing. Visibility is me or team.',
        body: (x) => ({ source: 'my-app', visibility: 'me', entries: [{ kind: x.kind, key: 'my-first-one', fields: { name: 'My first one' } }] }),
      },
      {
        method: 'POST',
        path: '/internal/claims',
        title: 'Add facts as a bot',
        more: 'Worker and layer are on the page of the bot, as Id and Writes to. Mint makes an entry, or finds the one it made before. Every fact needs a source_ref, which replaces what the bot said under it last time, and evidence.',
        needs: 'bot',
        body: (x) => ({
          worker: 'BOT_ID',
          layer: 'public/BOT_SOURCE',
          claims: [
            {
              subject: { mint: { id: `rbx:${x.kind}:my-first-one`, kind: x.kind } },
              predicate: 'name',
              value: 'My first one',
              source_ref: 'my-first-one:name',
              evidence: [{ url: 'https://example.com/where-it-says-so' }],
            },
          ],
        }),
      },
    ],
  },
  {
    title: 'Duplicates',
    list: [
      { method: 'GET', path: '/v0/review', title: 'Pairs that may be the same', more: 'Takes status: open, merged or dismissed.', needs: 'steward', try: () => '/v0/review?status=open' },
      { method: 'POST', path: '/v0/admin/merge', title: 'Merge one entry into another', more: 'Both must be of the same kind. Add review_id to close the pair it came from.', needs: 'steward', body: () => ({ from: 'ID_TO_FOLD_IN', into: 'ID_TO_KEEP' }) },
      { method: 'POST', path: '/v0/admin/split', title: 'Undo a merge', more: 'Takes the id that was merged away.', needs: 'steward', body: () => ({ id: 'ID_THAT_WAS_MERGED' }) },
      { method: 'POST', path: '/v0/admin/review/:id/dismiss', title: 'Say a pair is not the same', more: 'The pair leaves the queue.', needs: 'steward', try: () => '/v0/admin/review/REVIEW_ID/dismiss' },
      { method: 'POST', path: '/v0/admin/held/:id', title: 'Say who a held person is', more: 'Takes the id of a candidate, or null for somebody new. The held people are listed with the pairs.', needs: 'steward', try: () => '/v0/admin/held/HELD_ID', body: () => ({ entity: null }) },
    ],
  },
];

const pathOf = (e: Endpoint, x: Example) => e.try?.(x) ?? e.path;
const quoted = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

export function curlOf(e: Endpoint, origin: string, x: Example): string {
  const body = e.body?.(x);
  return [
    `curl -s ${e.method === 'POST' && !body ? '-X POST ' : ''}${quoted(origin + pathOf(e, x))}`,
    ...(e.needs ? [`-H "authorization: Bearer $TOKEN"`] : []),
    ...(body ? [`-H 'content-type: application/json'`, `-d ${quoted(JSON.stringify(body))}`] : []),
  ].join(' \\\n  ');
}

async function run(client: Client, e: Endpoint, x: Example): Promise<unknown> {
  return client.request<unknown>(e.method, pathOf(e, x), { body: e.body?.(x) });
}

function Row({ e, x, origin }: { e: Endpoint; x: Example; origin: string }) {
  const client = useApi();
  const [open, setOpen] = useState(false);
  const [answer, setAnswer] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const curl = curlOf(e, origin, x);
  const go = async () => {
    setBusy(true);
    try {
      setAnswer(JSON.stringify(await run(client, e, x), null, 2));
    } catch (err) {
      setAnswer((err as Error).message);
    }
    setBusy(false);
  };
  return (
    <li>
      <button type="button" className="endpoint" aria-expanded={open} onClick={() => setOpen(!open)}>
        <ChevronRight size={15} aria-hidden />
        <span className="endpoint-title">{e.title}</span>
        <code>
          <span className="verb">{e.method}</span> {e.path}
        </code>
      </button>
      {open && (
        <div className="endpoint-more">
          <p>
            {e.more}
            {e.needs && ` Needs the token of a ${e.needs}.`}
          </p>
          <div className="curl">
            <pre>{curl}</pre>
            <div className="curl-actions">
              {!e.needs && (
                <Button variant="frame" size="sm" icon={<Play size={14} />} disabled={busy} onClick={go}>
                  Run
                </Button>
              )}
              <CopyButton text={curl} label="Copy" />
            </div>
          </div>
          {answer !== null && (
            <pre className="curl-answer" aria-label="Answer">
              {answer.length > 20_000 ? `${answer.slice(0, 20_000)}\n…` : answer}
            </pre>
          )}
        </div>
      )}
    </li>
  );
}

export function ApiPage() {
  useTitle('API');
  const client = useApi();
  const { card, loading } = useSession();
  const [own] = useKinds(['company', 'person']);
  const kind = own ?? 'company';
  const first = useAsync(own && !loading ? `api-example:${kind}` : null, (signal) => client.query({ find: kind, where: [], limit: 1 }, { signal })).data?.results[0];
  const x: Example = { kind, id: first?.id ?? `rbx:${kind}:example`, word: first?.name?.split(/\s+/)[0] ?? 'example' };
  return (
    <div className="api-page">
      <PageHeader title="API" />
      <p className="api-about">Everything on these pages is also JSON at {client.base || window.location.origin}</p>
      <p className="api-about">
        Claude and other assistants connect over MCP at {client.base || window.location.origin}/mcp
        {card?.you.role === 'user' && (
          <>
            , with a key from <Link to="/settings/assistants">your settings</Link>
          </>
        )}
      </p>
      {ENDPOINTS.map((g) => (
        <section key={g.title}>
          <h2>{g.title}</h2>
          <ul>
            {g.list.map((e) => (
              <Row key={`${e.method} ${e.path}`} e={e} x={x} origin={client.base || window.location.origin} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
