/** Views made of blocks (CONTRACTS §26), and the counts by group they rest on (§6). */
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Reach } from '../src/auth.js';
import { withDates } from '../src/pages.js';
import { createTestDb, DB_NAME } from './global-setup.js';
import { ADMIN, nameClaim, setupApp, uid } from './helpers.js';

const t = setupApp({ urls: createTestDb(`${DB_NAME}_pages`), env: 'prod' });
type Auth = Record<string, string>;
const who = {} as Record<'owner' | 'editor' | 'member', Auth>;
const [acme, bolt] = [uid('company'), uid('company')];
const people = [uid('person'), uid('person'), uid('person')];
const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

const date = (id: string) => ({ id, subject_kinds: ['person'], object_kind: null, cardinality: 'one', meta: { label: id, value_type: 'date', filterable: true } });
beforeAll(async () => {
  const admin = { authorization: `Bearer ${ADMIN}` };
  for (const role of ['owner', 'editor', 'member'] as const) who[role] = { authorization: `Bearer ${(await t.post('/v0/admin/users', { id: role, name: `The ${role}`, role }, admin)).body.token}` };
  expect((await t.post('/v0/admin/predicates', { predicates: [date('seen_at')] }, admin)).status).toBe(200);
  const seen = [ago(1), ago(2), '2020-03-02T03:00:00.000Z'];
  const r = await t.write('public/test', [
    nameClaim(acme, 'Acme'),
    nameClaim(bolt, 'Bolt'),
    ...people.flatMap((p, i) => [
      nameClaim(p, `Person ${i}`),
      { subject: { id: p }, predicate: 'seen_at', value: seen[i], source_ref: 'x' },
      { subject: { id: p }, predicate: 'worked_at', object: { id: acme }, valid_from: '2020-01-01', source_ref: 'x' },
    ]),
    { subject: { id: people[0] }, predicate: 'worked_at', object: { id: bolt }, valid_from: '2021-06-01', source_ref: 'x' },
    { subject: { id: people[0] }, predicate: 'headline', value: 'Lisbon', source_ref: 'x' },
  ]);
  expect(r.body.details).toBeUndefined();
});

const run = async (block: unknown, headers?: Auth, more = {}) => (await t.post('/v0/views/run', { block, ...more }, headers)).body;
const page = { name: 'Questions', blocks: [{ show: 'number', title: 'How many people?', query: { find: 'person' } }] };

describe('counts by group', () => {
  const group = async (g: object, more = {}) => (await t.post('/v0/query', { find: 'person', where: [], group: g, count: true, ...more })).body;
  it('by link, largest first, each entry once in each group', async () => {
    const r = await group({ predicate: 'worked_at' });
    expect(r.groups).toMatchObject([{ entity: { id: acme, name: 'Acme' }, n: 3 }, { entity: { id: bolt }, n: 1 }]);
    expect(r).toMatchObject({ count: 3, group_count: 2, ungrouped: 0, results: [] });
    const some = await group({ predicate: 'worked_at' }, { limit: 1, where: [{ edge: { predicate: 'worked_at', to: bolt } }] });
    expect(some).toMatchObject({ count: 1, group_count: 2, groups: [{ n: 1 }] });
  });
  it('by value, saying how many have none', async () => {
    expect(await group({ predicate: 'headline' })).toMatchObject({ groups: [{ value: 'Lisbon', n: 1 }], ungrouped: 2 });
  });
  it('by period, in order, in the time zone asked for', async () => {
    const r = await group({ predicate: 'seen_at', by: 'day', tz: 'America/Chicago' });
    expect(r.groups[0]).toEqual({ from: '2020-03-01', n: 1 });
    expect((await group({ predicate: 'seen_at', by: 'month' })).groups[0].from).toBe('2020-03-01');
    // A link's date without a time is that day everywhere.
    expect((await group({ predicate: 'worked_at', by: 'day', tz: 'America/Chicago' })).groups).toEqual([{ from: '2020-01-01', n: 3 }, { from: '2021-06-01', n: 1 }]);
  });
  it('refuses what cannot be grouped', async () => {
    for (const [g, more] of [[{ predicate: 'nope' }, {}], [{ predicate: 'headline', by: 'day' }, {}], [{ predicate: 'seen_at', by: 'day', tz: 'Mars' }, {}], [{ predicate: 'worked_at' }, { columns: [{ predicate: 'name' }] }]] as const) {
      expect(await group(g, more)).toHaveProperty('error', 'validation');
    }
  });
});

describe('dates in words', () => {
  const now = new Date('2026-12-26T01:30:00.000Z');
  const of = (gte: string, tz?: string) => withDates({ gte }, now, tz).gte;
  it('are worked out where the person is', () => {
    expect([of('today'), of('today', 'America/Chicago'), of('today-7d'), of('week'), of('month-1m'), of('year'), of('now-24h'), of('now-10min')]).toEqual([
      '2026-12-26', '2026-12-25', '2026-12-19', '2026-12-21', '2026-11-01', '2026-01-01', '2026-12-25T01:30:00.000Z', '2026-12-26T01:20:00.000Z',
    ]);
    expect(withDates({ from: 'today-1m' }, new Date('2026-03-31T12:00:00Z'))).toEqual({ from: '2026-02-28' });
    // The end of a day is in it; other text is left alone.
    expect(withDates({ lte: 'today', contains: 'today', from: 'rbx:person:today' }, now)).toEqual({ lte: '2026-12-26T23:59:59.999Z', contains: 'today', from: 'rbx:person:today' });
  });
});

describe('blocks', () => {
  it('answer in the shape of the question', async () => {
    expect(await run({ show: 'number', query: { find: 'person', where: [{ attr: { predicate: 'seen_at', gte: 'today-7d' } }] } })).toMatchObject({ show: 'number', count: 2 });
    const table = await run({ show: 'table', query: { find: 'person', columns: [{ predicate: 'worked_at' }], sort: { predicate: 'name' }, limit: 2 } });
    expect([table.count, table.results.length, table.results[0].cells.worked_at.items.length]).toEqual([3, 2, 2]);
    const rest = await run({ show: 'table', query: { find: 'person', sort: { predicate: 'name' }, limit: 2 } }, undefined, { cursor: table.next });
    expect(rest.results.map((r: any) => r.name)).toEqual(['Person 2']);
    expect((await run({ show: 'board', query: { find: 'person' }, group: { predicate: 'worked_at' } })).results[0].cells).toHaveProperty('worked_at');
    const timeline = await run({ show: 'timeline', query: { find: 'person' }, date: 'seen_at' });
    expect(timeline.results.map((r: any) => r.name)).toEqual(['Person 0', 'Person 1', 'Person 2']);
    expect((await run({ show: 'chart', query: { find: 'person' }, group: { predicate: 'worked_at' } })).groups).toHaveLength(2);
    const graph = await run({ show: 'graph', query: { find: 'person' }, links: [{ dir: 'out', predicates: ['worked_at'] }] });
    expect(graph.results.flatMap((r: any) => r.context)).toHaveLength(4);
    expect((await run({ show: 'connections', question: { op: 'shared', from: people[0], to: people[1] } })).results[0].entity.id).toBe(acme);
  });
  it('are answered as the person asking', async () => {
    const block = { show: 'number', query: { find: 'person', where: [{ name: 'Hidden' }] } };
    const you = (await t.get('/v0/server', who.owner)).body.you;
    await t.post('/v0/me/claims', { layer: 'user/owner/notes', claims: [nameClaim(`local:person:${you.local_ids}hidden`, 'Hidden')] }, who.owner);
    expect([(await run(block, who.owner)).count, (await run(block, who.editor)).count, (await run(block)).count]).toEqual([1, 0, 0]);
  });
});

describe('pages', () => {
  const make = (space: string, auth: Auth, body: object = page) => t.post('/v0/views', { space, ...body }, auth);

  it('belong to one person or to the team', async () => {
    const mine = (await make('me', who.owner)).body;
    const ours = (await make('team', who.owner, { ...page, name: 'Ours' })).body;
    expect(mine).toMatchObject({ space: 'me', name: 'Questions', blocks: [{ show: 'number' }], can_undo: false, via: null, changed_by: { id: 'owner', name: 'The owner' } });
    const seen = async (auth?: Auth) => (await t.get('/v0/views', auth)).body.views.map((v: any) => v.name);
    expect([await seen(who.owner), await seen(who.editor), await seen(who.member), await seen()]).toEqual([['Ours', 'Questions'], ['Ours'], [], []]);
    expect((await t.get(`/v0/views/${mine.id}`, who.editor)).status).toBe(404);
    expect((await t.put(`/v0/views/${mine.id}`, page, who.editor)).status).toBe(404);
    expect((await t.del(`/v0/views/${mine.id}`, who.editor)).status).toBe(404);
    expect((await make('team', who.member)).status).toBe(403);
    expect((await make('me', { ...who.owner, 'x-rebox-see': 'team' })).status).toBe(403);
    // Listed with the other saved views, which is what the explorer's sidebar reads.
    const listed = (await t.post('/v0/query', { find: 'view', where: [], columns: [{ predicate: 'view_kind' }] }, who.editor)).body.results;
    expect(listed.map((r: any) => [r.id, r.cells.view_kind.items[0].value])).toEqual([[`local:view:${ours.id}`, '@page']]);
    // The team's can be changed by anyone in it, and goes away with all it held.
    expect((await t.put(`/v0/views/${ours.id}`, { ...page, name: 'Theirs' }, who.editor)).body).toMatchObject({ name: 'Theirs', can_undo: true, changed_by: { id: 'editor' } });
    for (const v of [mine, ours]) expect((await t.del(`/v0/views/${v.id}`, who.owner)).body).toEqual({ deleted: v.id });
    expect(await seen(who.owner)).toEqual([]);
    expect(await t.owner`select 1 from view_page`).toHaveLength(0);
  });

  it('tell whoever follows changes about every one, and can go back', async () => {
    const { id } = (await make('me', who.owner)).body;
    const after = (await t.get('/v0/stats', who.owner)).body.last_seq;
    const next = { ...page, blocks: [...page.blocks, { show: 'text', text: 'More' }] };
    expect((await t.put(`/v0/views/${id}`, next, who.owner)).body.blocks).toHaveLength(2);
    expect((await t.get(`/v0/changes?after=${after}`, who.owner)).body.changes.map((c: any) => c.subject)).toContain(`local:view:${id}`);
    expect((await t.get(`/v0/changes?after=${after}`, who.editor)).body.changes).toEqual([]);
    expect((await t.post(`/v0/views/${id}/undo`, {}, who.owner)).body.blocks).toHaveLength(1);
    expect((await t.post(`/v0/views/${id}/undo`, {}, who.owner)).body.blocks).toHaveLength(2);
  });

  it('hold more than a claim could', async () => {
    const text = Array.from({ length: 900 }, () => Math.random().toString(36)).join(' ').slice(0, 9_900);
    expect((await make('me', who.owner, { name: 'Long', blocks: [{ show: 'text', text }] })).body.blocks[0].text).toBe(text);
  });

  it('are refused with the block that is wrong', async () => {
    const wrong = async (...blocks: object[]) => {
      const r = await make('me', who.owner, { name: 'Wrong', blocks });
      return [r.status, r.body.details.map((d: any) => d.message).join('; ')];
    };
    expect(await wrong(page.blocks[0]!, { show: 'table', query: { find: 'person', where: [{ attr: { predicate: 'nope', eq: 1 } }] } })).toEqual([400, 'block 2: unknown predicate "nope"']);
    expect((await wrong({ show: 'graph', query: { find: 'person' }, links: [{ dir: 'out', predicates: ['nope'] }] }))[1]).toContain('block 1: unknown predicate');
    expect((await wrong({ show: 'timeline', query: { find: 'person' }, date: 'worked_at' }))[1]).toContain('not a date');
    expect((await wrong({ show: 'script', text: 'x' }))[0]).toBe(400);
    expect((await wrong({ show: 'table', query: { find: 'person', where: [{ attr: { predicate: 'seen_at', gte: 'today-7d' } }, { nonsense: 1 }] } }))[0]).toBe(400);
  });
});

describe('an assistant', () => {
  const open: Client[] = [];
  afterAll(() => Promise.all(open.map((c) => c.close())));
  async function connect(auth: Auth, sees: Reach, writes: boolean) {
    const { key } = (await t.post('/v0/me/assistants', { name: 'Claude', sees, writes }, auth)).body;
    const client = new Client({ name: 'test', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL('https://graph.test/mcp'), { fetch: async (url, init) => t.app.request(url instanceof URL ? url.href : url, init), requestInit: { headers: { authorization: `Bearer ${key}` } } }));
    open.push(client);
    return {
      tools: async () => (await client.listTools()).tools,
      use: async (name: string, args: Record<string, unknown> = {}): Promise<any> => {
        const r = await client.callTool({ name, arguments: args });
        const text = (r.content as { text: string }[])[0]!.text;
        return r.isError ? { error: text } : JSON.parse(text);
      },
    };
  }

  it('makes a view for questions, changes it, and is told what each block finds', async () => {
    const a = await connect(who.owner, 'me', true);
    const blocks = [
      { show: 'number', title: 'Who was seen this week?', query: { find: 'person', where: [{ attr: { predicate: 'seen_at', gte: 'today-7d' } }] } },
      { show: 'chart', title: 'Where do people work?', query: { find: 'person' }, group: { predicate: 'worked_at' } },
    ];
    expect((await a.use('try_view', { blocks })).blocks[1].groups[0]).toMatchObject({ of: { name: 'Acme' }, n: 3 });
    const saved = await a.use('save_view', { name: 'People', blocks });
    expect(saved).toMatchObject({ who_can_see: 'Only me', page: `https://graph.test/v/${saved.id}`, finds: [{ matches: 2 }, { matches: 4 }] });
    expect((await t.get(`/v0/views/${saved.id}`, who.owner)).body).toMatchObject({ name: 'People', via: 'Claude', changed_by: { id: 'owner' } });
    const more = await a.use('save_view', { id: saved.id, name: 'People', blocks: [...blocks, { show: 'table', query: { find: 'person', where: [{ name: 'Person' }], columns: [{ predicate: 'worked_at' }] } }] });
    expect(more.finds[2].first[0]).toMatchObject({ worked_at: expect.arrayContaining(['Acme']) });
    expect((await a.use('list_views')).views).toContainEqual(expect.objectContaining({ id: saved.id, blocks: 3 }));
    expect((await a.use('read_view', { id: saved.id })).blocks).toHaveLength(3);
    expect((await a.use('save_view', { name: 'Bad', blocks: [{ show: 'number', query: { find: 'nope' } }] })).error).toContain('block 1: unknown kind');
    expect(await a.use('delete_view', { id: saved.id })).toEqual({ deleted: saved.id });
  });

  it('writes only when it may, and only where it sees', async () => {
    const reader = await connect(who.owner, 'me', false);
    const names = (await reader.tools()).map((x) => x.name);
    expect(names).toEqual(expect.arrayContaining(['try_view', 'list_views', 'read_view']));
    expect(names).not.toContain('save_view');
    const team = await connect(who.editor, 'team', true);
    expect((await team.use('save_view', { ...page, who_can_see: 'me' })).error).toBeTruthy();
    expect(await team.use('save_view', page)).toMatchObject({ who_can_see: 'Team' });
  });
});
