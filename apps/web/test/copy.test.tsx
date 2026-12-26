import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createClient, type EntityView, type Predicate, type ServerCard } from '../src/api';
import { CopyTo } from '../src/components/CopyTo';
import { clearCache } from '../src/lib/hooks';
import { HOME, removeServer, saveServer } from '../src/lib/servers';
import { ServerProvider } from '../src/lib/session';
import { PREDICATES, fact, mockFetch, ref } from './fixtures';

const FIRM_URL = 'https://harbor.example.com';
const FIRM = 'harbor.example.com';
const YOU: ServerCard['you'] = { role: 'user', can_read: true, id: 'ines', name: 'Ines', local_ids: 'uaaa-', can: { publish: true, suggest: true, team: true }, spaces: ['team', 'me'] };
const graph = (name: string, access: 'public' | 'private', you = YOU): ServerCard => ({ rebox: 'v0', name, description: null, access, kinds: ['company', 'person'], you });

const FIELDS: Predicate[] = [...PREDICATES, { id: 'x_handle', subject_kinds: ['person', 'company'], object_kind: null, cardinality: 'one', meta: { label: 'X handle', identity: true, normalize: 'handle' } }];

const TIDEPOOL = ref('rbx:company:tidepool', 'Tidepool');
const JONAS = ref('rbx:person:jonas', 'Jonas Lindqvist');
const MAYA = ref('rbx:person:maya', 'Maya Okafor');
const founded = (who: typeof JONAS) => fact({ predicate: 'founded', subject: who, object: TIDEPOOL, valid_from: '2022-01-01T00:00:00.000Z' });
const say = (subject: typeof JONAS, predicate: string, value: unknown, more = {}) => fact({ predicate, value, subject, ...more });
const entry = (e: typeof JONAS, facts: EntityView['facts'], incoming: EntityView['incoming'] = []): EntityView => ({ ...e, merged_from: [], facts: [say(e, 'name', e.name), ...facts], incoming });

/** What a visitor of SF Startups is shown. */
const PUBLIC = [
  entry(TIDEPOOL, [say(TIDEPOOL, 'domain', 'tidepool.example'), say(TIDEPOOL, 'founded_year', 2022), say(TIDEPOOL, 'yc_batch', 'W22')], [founded(JONAS), founded(MAYA)]),
  entry(JONAS, [founded(JONAS)]),
  entry(MAYA, [say(MAYA, 'x_handle', 'mayaokafor'), founded(MAYA)]),
];
const at = (id: string) => `GET /v0/entities/${encodeURIComponent(id)}`;
/** Harbor Ventures knows Maya by her handle, has somebody with Jonas's name, and has no field for YC batches. */
const MAYA_THERE = { ...MAYA, id: 'rbx:person:maya-there' };
const JONAS_THERE = { ...JONAS, id: 'local:person:t-jonas' };
const there = (): Parameters<typeof mockFetch>[0] => {
  let n = 0;
  const match = (body: unknown) => ({
    entries: (body as { entries: { name: string }[] }).entries.map((e) => ({ same: e.name === MAYA.name ? MAYA_THERE : null, named: e.name === JONAS.name ? [JONAS_THERE] : [] })),
  });
  const edit = (body: unknown) => ({ published: true, entities: (body as { new?: object }).new ? { it: `local:company:t-${++n}` } : {}, action: `a${n}` });
  return {
    'GET /v0/predicates': () => FIELDS.filter((p) => p.id !== 'yc_batch'),
    'POST /v0/match': match,
    'POST /v0/crm/team/match': match,
    'POST /v0/edits': edit,
    'POST /v0/crm/team/edits': edit,
    'POST /v0/crm/team/entries/remove': () => ({ deleted: 1 }),
    [at(MAYA_THERE.id)]: () => entry(MAYA_THERE, [say(MAYA_THERE, 'x_handle', 'mayaokafor')]),
    [at(JONAS_THERE.id)]: () => entry(JONAS_THERE, []),
  };
};

/** SF Startups is open, with the person signed in to it and to Harbor Ventures. */
function show(ids: string[], { open, you, visible = PUBLIC }: { open?: EntityView; you?: ServerCard['you']; visible?: EntityView[] } = {}) {
  clearCache();
  saveServer({ key: HOME, url: '', token: 'rbxu_home' });
  saveServer({ key: FIRM, url: FIRM_URL, name: 'Harbor Ventures', access: 'private', token: 'rbxu_firm' });
  const sf = mockFetch({ 'GET /v0/server': () => graph('SF Startups', 'public'), 'GET /v0/predicates': () => FIELDS });
  const visitor = mockFetch(Object.fromEntries(visible.map((v) => [at(v.id), () => v])));
  const firm = mockFetch({ 'GET /v0/server': () => graph('Harbor Ventures', 'private', you), ...there() });
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => (String(input).startsWith(FIRM_URL) ? firm.fetch(input, init) : visitor.fetch(input, init)));
  render(
    <ServerProvider serverKey={HOME} client={createClient({ fetch: sf.fetch })}>
      <MemoryRouter>
        <CopyTo ids={ids} open={open} onClose={() => {}} />
      </MemoryRouter>
    </ServerProvider>,
  );
  return { visitor, asked: () => firm.calls.find((c) => c.url.endsWith('/v0/crm/team/match'))?.body, posts: () => firm.calls.filter((c) => c.method === 'POST' && !c.url.endsWith('/match')).map((c) => [c.url.replace(FIRM_URL, ''), c.body]) as [string, any][] };
}
const rows = async () => within(await screen.findByRole('list', { name: 'What is copied' })).getAllByRole('listitem').map((r) => r.textContent);

afterEach(() => {
  vi.unstubAllGlobals();
  removeServer(FIRM);
});

describe('copying to another graph', () => {
  it('shows what it would bring, writes that for the team, and takes it back', async () => {
    const secret = say(TIDEPOOL, 'headcount', 41, { layer: 'firm/crm' });
    const { visitor, asked, posts } = show([TIDEPOOL.id], { open: { ...PUBLIC[0]!, facts: [...PUBLIC[0]!.facts, secret] } });
    await userEvent.click(await screen.findByRole('radio', { name: 'Team' }));
    expect(await rows()).toEqual([expect.stringContaining('New, 2 facts'), expect.stringContaining('Same name. Choose…'), expect.stringMatching(/Maya Okafor.*Already there$/)]);
    expect(screen.getByText(/^Harbor Ventures has no field for YC batch, so that is left out\. Only what everyone can see on SF Startups is copied; 1 private fact stays there\./)).toBeTruthy();

    expect(screen.getByRole('button', { name: 'Copy 3 entries for the team' }).hasAttribute('disabled')).toBe(true);
    await userEvent.click(screen.getByRole('combobox', { name: 'Jonas Lindqvist there' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Same name there: add to it' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Copy 3 entries for the team' }));
    expect(await screen.findByText(/^1 new entry and 2 entries with something added/)).toBeTruthy();
    // Everything it read, it read as a visitor.
    expect(visitor.calls.map((c) => c.headers.authorization)).toEqual([undefined, undefined, undefined]);
    expect(asked()).toMatchObject({ entries: [{ kind: 'company', name: 'Tidepool', keys: { domain: ['tidepool.example'] } }, { keys: {} }, { keys: { x_handle: ['mayaokafor'] } }] });
    const from = (e: typeof JONAS) => ({ note: 'Copied from SF Startups', source: `${window.location.origin}/e/${encodeURIComponent(e.id)}` });
    const new1 = 'local:company:t-1';
    expect(posts()).toEqual([
      ['/v0/crm/team/edits', {
        new: { it: { kind: 'company' } },
        changes: [
          { op: 'set', subject: { new: 'it' }, predicate: 'name', value: 'Tidepool' },
          { op: 'set', subject: { new: 'it' }, predicate: 'domain', value: 'tidepool.example' },
          { op: 'set', subject: { new: 'it' }, predicate: 'founded_year', value: 2022 },
        ],
        ...from(TIDEPOOL),
      }],
      ...[[JONAS, JONAS_THERE.id], [MAYA, MAYA_THERE.id]].map(([who, id]) => ['/v0/crm/team/edits', { changes: [{ op: 'set', subject: { id }, predicate: 'founded', object: { id: new1 }, valid_from: '2022-01-01' }], ...from(who as typeof JONAS) }]),
    ]);

    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(await screen.findByText('Harbor Ventures is as it was before.')).toBeTruthy();
    const unlink = (id: string) => ['/v0/crm/team/edits', { changes: [{ op: 'remove', subject: { id }, predicate: 'founded', object: { id: new1 } }] }];
    expect(posts().slice(3)).toEqual([unlink(MAYA_THERE.id), unlink(JONAS_THERE.id), ['/v0/crm/team/entries/remove', { ids: [new1] }]]);
  });

  it('leaves out what is unticked, and adds a namesake as somebody new when told so', async () => {
    const { posts } = show([TIDEPOOL.id], { open: PUBLIC[0] });
    await userEvent.click(await screen.findByRole('radio', { name: 'All members' }));
    await userEvent.click(await screen.findByRole('checkbox', { name: 'Copy Maya Okafor' }));
    await userEvent.click(screen.getByRole('combobox', { name: 'Jonas Lindqvist there' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Someone or something else: add new' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Copy 2 entries for all members' }));
    expect(await screen.findByText(/^2 new entries\./)).toBeTruthy();
    expect(posts().map(([path, body]) => [path, body.new, body.changes.length])).toEqual([['/v0/edits', { it: { kind: 'company' } }, 3], ['/v0/edits', { it: { kind: 'person' } }, 2]]);
  });

  it('sends one suggestion where the person may only suggest', async () => {
    const { posts } = show([TIDEPOOL.id, MAYA.id], { you: { ...YOU, can: { suggest: true }, spaces: [] } });
    await userEvent.click(await screen.findByRole('button', { name: 'Suggest 2 entries' }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    const [, body] = posts()[0]!;
    expect(body.new).toEqual({ n0: { kind: 'company' } });
    expect(body.changes.at(-1)).toEqual({ op: 'set', subject: { id: MAYA_THERE.id }, predicate: 'founded', object: { new: 'n0' }, valid_from: '2022-01-01' });
    expect(await screen.findByText('Sent to the stewards of Harbor Ventures')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  });

  it('refuses what a visitor cannot open', async () => {
    show(['local:company:t-stealth']);
    expect(await screen.findByText(/This is private to SF Startups, so it stays there/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Copy/ })).toBeNull();
    cleanup();
    show([TIDEPOOL.id, 'local:company:t-stealth']);
    expect(await screen.findByText(/1 entry is private to SF Startups and stays there\./)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Copy 1 entry for all members' })).toBeTruthy();
  });
});
