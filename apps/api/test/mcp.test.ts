/** Assistants over MCP (CONTRACTS §23), asked through the protocol's own client. */
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { GraphRole, Reach } from '../src/auth.js';
import { createTestDb, DB_NAME } from './global-setup.js';
import { ADMIN, nameClaim, setupApp, uid } from './helpers.js';

const urls = createTestDb(`${DB_NAME}_mcp`);
const t = setupApp({ urls, env: 'prod' });
const closed = setupApp({ urls, env: 'prod', config: { access: 'private' } });
const admin = { authorization: `Bearer ${ADMIN}` };
type Auth = Record<string, string>;
const person = {} as Record<GraphRole, Auth>;
const acme = uid('company');
const founder = uid('person');
let osprey: string;
let diary: string;

const TEAM = 'teamsecret';
const OWN = 'ownsecret';

const open: Client[] = [];
afterAll(() => Promise.all(open.map((c) => c.close())));
async function connect(key?: string, { app = t, era = 'legacy' as 'legacy' | 'auto' } = {}) {
  const client = new Client({ name: 'test', version: '1' }, { versionNegotiation: { mode: era } });
  await client.connect(
    new StreamableHTTPClientTransport(new URL('https://graph.test/mcp'), {
      fetch: async (url, init) => app.app.request(url instanceof URL ? url.href : url, init),
      ...(key ? { requestInit: { headers: { authorization: `Bearer ${key}` } } } : {}),
    }),
  );
  open.push(client);
  return {
    client,
    tools: async () => (await client.listTools()).tools.map((x) => x.name).sort(),
    async use(name: string, args: Record<string, unknown> = {}): Promise<any> {
      const r = await client.callTool({ name, arguments: args });
      const text = (r.content as { text: string }[])[0]!.text;
      return r.isError ? { error: text } : JSON.parse(text);
    },
  };
}
async function key(who: Auth, sees: Reach, writes = false): Promise<{ id: string; key: string }> {
  const r = await t.post('/v0/me/assistants', { name: 'Claude', sees, writes }, who);
  expect([r.status, r.body.key]).toEqual([201, expect.stringMatching(/^rbxa_[0-9a-f]{12}_[0-9a-f]{32}$/)]);
  return r.body;
}

beforeAll(async () => {
  for (const role of ['member', 'editor', 'owner'] as const) {
    const r = await t.post('/v0/admin/users', { id: role, name: `The ${role}`, role }, admin);
    person[role] = { authorization: `Bearer ${r.body.token}` };
  }
  await t.write('public/test', [
    nameClaim(acme, 'Acme Robots'),
    nameClaim(founder, 'Ada Reyes'),
    { subject: { id: acme }, predicate: 'headcount', value: 12, source_ref: 'x' },
    { subject: { id: founder }, predicate: 'founded', object: { id: acme }, valid_from: '2020-01-01', source_ref: 'x' },
  ]);
  for (const [space, word] of [['team', TEAM], ['me', OWN]] as const) {
    const at = `/v0/crm/${space}`;
    const field = await t.post(`${at}/fields`, { kind: 'company', name: `Heat ${word}`, type: 'select', options: [{ label: 'Hot' }, { label: 'Cold' }] }, person.owner);
    const pipeline = await t.post(`${at}/pipelines`, { kind: 'company', name: `Deals ${word}` }, person.owner);
    const made = await t.post(`${at}/entries`, { kind: 'company', name: `Osprey ${word}` }, person.owner);
    if (space === 'team') osprey = made.body.id;
    else diary = made.body.id;
    const done = [
      field, pipeline, made,
      await t.patch(`${at}/entries/${acme}`, { values: { [field.body.id]: 'Hot' } }, person.owner),
      await t.post(`${at}/pipelines/${pipeline.body.id}/cards`, { entity: acme, title: word, value: 5e6 }, person.owner),
      await t.post(`${at}/notes`, { type: 'call', body: word, entries: [acme] }, person.owner),
      await t.post(`${at}/tasks`, { title: word, entries: [acme] }, person.owner),
      await t.post(`${at}/edits`, { changes: [{ op: 'set', subject: { id: acme }, predicate: 'description', value: word }] }, person.owner),
    ];
    expect(done.filter((r) => r.status >= 300).map((r) => r.body)).toEqual([]);
  }
});

const READS = ['about_graph', 'explore_graph', 'find_entries', 'get_entry', 'inspect_sources', 'resolve_identity', 'search', 'try_view'];
/** With a private space in sight. */
const VIEWS = [...READS, 'list_views', 'read_view'].sort();

describe('what an assistant sees', () => {
  /** Everything the reading tools have to say. */
  async function all(a: Awaited<ReturnType<typeof connect>>) {
    const answers = [
      await a.use('about_graph'),
      await a.use('explore_graph', { question: { op: 'discover', find: 'company', where: [{ name: 'Osprey' }] } }),
      await a.use('inspect_sources', { subject: acme, predicate: 'description' }),
      await a.use('resolve_identity', { kind: 'company', name: `Osprey ${OWN}` }),
      await a.use('search', { text: 'Osprey' }),
      await a.use('search', { text: 'Acme' }),
      await a.use('get_entry', { id: acme }),
      await a.use('get_entry', { id: osprey }),
      await a.use('get_entry', { id: diary }),
      await a.use('find_entries', { kind: 'company', show: ['description'] }),
    ];
    // Asking for one that is out of sight names what there is, after the words it was asked with.
    for (const word of [TEAM, OWN]) answers.push(await a.use('read_pipeline', { pipeline: `Deals ${word}` }).then((r) => r.error?.split('; ')[1] ?? r, () => null));
    return JSON.stringify(answers);
  }
  const cases: [string, () => Promise<string | undefined>, { team: boolean; own: boolean }][] = [
    ['no key', async () => undefined, { team: false, own: false }],
    ['everyone', async () => (await key(person.owner, 'everyone')).key, { team: false, own: false }],
    ['team', async () => (await key(person.owner, 'team')).key, { team: true, own: false }],
    ['me', async () => (await key(person.owner, 'me')).key, { team: true, own: true }],
    ['me, of somebody else', async () => (await key(person.editor, 'me')).key, { team: true, own: false }],
    ['me, of a member', async () => (await key(person.member, 'me')).key, { team: false, own: false }],
  ];
  it.each(cases)('%s', async (name, make, sees) => {
    const a = await connect(await make());
    const said = await all(a);
    expect(said).toContain('Acme Robots');
    expect({ team: said.includes(TEAM), own: said.includes(OWN) }).toEqual(sees);
    expect((await a.tools()).filter((x) => x !== 'read_pipeline')).toEqual(sees.team || name.startsWith('me') ? VIEWS : READS);
  });

  it('uses the same graph questions and evidence with an assistant key', async () => {
    const a = await connect((await key(person.owner, 'me')).key);
    const path = await a.use('explore_graph', { question: { op:'path', from:founder, to:acme } });
    expect(path).toMatchObject({ truncated:false, results:[{entity:{id:acme}, facts:[{predicate:'founded',who_can_see:'Everyone'}]}] });
    const find = await a.use('explore_graph', { question: {
      op:'discover', find:'person', where:[{edge:{predicate:'founded',to:acme,started:{from:'2019-01-01'}}}],
    } });
    expect(find.results[0].entity.id).toBe(founder);
    const sources = await a.use('inspect_sources', { subject:acme, predicate:'description' });
    expect(sources.sources).toMatchObject([
      { verdict:'selected', fact:{value:OWN,who_can_see:'Only me'} },
      { verdict:'differs', fact:{value:TEAM,who_can_see:'Team'} },
    ]);
    const check = await a.use('resolve_identity', {kind:'company',name:'Acme Robots'});
    expect(check).toMatchObject({status:'review',id:null,candidates:[{entity:{id:acme}}]});
    const visitor = await connect();
    expect((await visitor.use('inspect_sources', {subject:acme,predicate:'description'})).error).toBeTruthy();
    expect((await visitor.use('explore_graph',{question:{op:'path',from:founder,to:diary}})).error).toBeTruthy();
    expect((await visitor.use('resolve_identity',{kind:'company',name:`Osprey ${OWN}`})).candidates).toEqual([]);
  });

  it('says who can see each thing', async () => {
    const a = await connect((await key(person.owner, 'me')).key);
    const e = await a.use('get_entry', { id: acme });
    expect(e).toMatchObject({ name: 'Acme Robots', who_can_see: 'Everyone', page: `https://graph.test/e/${encodeURIComponent(acme)}` });
    expect(e.facts).toContainEqual(expect.objectContaining({ field: 'Headcount', value: 12, who_can_see: 'Everyone' }));
    // The narrowest of two answers to one question is the one that counts, as in the explorer.
    expect(e.facts).toContainEqual(expect.objectContaining({ field: 'Description', value: OWN, who_can_see: 'Only me' }));
    expect(e.linked_from).toContainEqual(expect.objectContaining({ entry: { id: founder, name: 'Ada Reyes', kind: 'person' }, since: '2020-01-01', who_can_see: 'Everyone' }));
    expect(e.kept_by).toMatchObject([
      { who_can_see: 'Team', fields: { [`Heat ${TEAM}`]: 'Hot' }, pipelines: [{ pipeline: `Deals ${TEAM}`, stage: 'To do', value: '5000000 USD' }], notes: [{ type: 'call', by: 'The owner', text: TEAM }], open_tasks: [{ title: TEAM }] },
      { who_can_see: 'Only me', notes: [{ text: OWN }] },
    ]);
    expect((await a.use('search', { text: 'Osprey' })).entries.map((x: any) => x.who_can_see).sort()).toEqual(['Only me', 'Team']);
    const board = await a.use('read_pipeline', { pipeline: `deals ${TEAM}` });
    expect(board).toMatchObject({ who_can_see: 'Team', stages: [{ stage: 'To do', cards_in_all: 1, total: '5000000 USD', cards: [{ entry: { name: 'Acme Robots' } }] }, {}, {}] });
  });

  it('follows the account: a closed one, or a lesser role, takes its assistants along', async () => {
    const made = await t.post('/v0/admin/users', { id: 'leaver', role: 'editor' }, admin);
    const mine = { authorization: `Bearer ${made.body.token}` };
    const a = await connect((await key(mine, 'team')).key);
    expect(await a.tools()).toContain('read_pipeline');
    await t.patch('/v0/admin/users/leaver', { role: 'member' }, admin);
    expect(await a.tools()).toEqual(READS);
    expect(JSON.stringify(await a.use('get_entry', { id: acme }))).not.toContain(TEAM);
    await t.patch('/v0/admin/users/leaver', { status: 'revoked' }, admin);
    await expect(a.use('search', { text: 'Acme' })).rejects.toThrow();
    await t.patch('/v0/admin/users/leaver', { status: 'active' }, admin);
    await expect(a.use('search', { text: 'Acme' })).rejects.toThrow();
  });
});

describe('find_entries', () => {
  it('takes fields, links, options and stages by name', async () => {
    const a = await connect((await key(person.owner, 'team')).key);
    const names = async (q: object) => {
      const r = await a.use('find_entries', { kind: 'company', ...q });
      return r.error ?? r.entries.map((e: any) => e.name);
    };
    expect(await names({ where: [{ field: 'Headcount', at_least: 10 }] })).toEqual(['Acme Robots']);
    expect(await names({ where: [{ field: 'headcount', at_least: 13 }] })).toEqual([]);
    expect(await names({ where: [{ field: 'founded', linked_to: founder }] })).toEqual(['Acme Robots']);
    expect(await names({ where: [{ field: `Heat ${TEAM}`, is: 'hot' }] })).toEqual(['Acme Robots']);
    expect(await names({ where: [{ field: `Heat ${TEAM}`, is: 'Cold' }] })).toEqual([]);
    expect(await names({ pipeline: `Deals ${TEAM}`, stage: 'To do' })).toEqual(['Acme Robots']);
    expect(await names({ pipeline: `Deals ${TEAM}`, stage: 'Done' })).toEqual([]);
    expect(await names({ where: [{ field: 'shoe size', is: 4 }] })).toMatch(/^no field called "shoe size"; there is .*Headcount/);
    const shown = await a.use('find_entries', { kind: 'company', name: 'Acme', show: ['Headcount', `Heat ${TEAM}`, 'founded'] });
    expect(shown.entries[0]).toMatchObject({ Headcount: { value: 12, who_can_see: 'Everyone' }, [`Heat ${TEAM}`]: { value: 'Hot', who_can_see: 'Team' } });
  });
});

describe('notes', () => {
  it('only with a key that may add them, only where few can see them, and signed by both', async () => {
    const reader = await connect((await key(person.editor, 'team')).key);
    expect(await reader.tools()).not.toContain('add_note');
    const a = await connect((await key(person.editor, 'team', true)).key);
    expect(await a.use('add_note', { entry: acme, text: 'They hired a CFO', type: 'meeting', who_can_see: 'team' })).toMatchObject({ added: 'meeting', to: [{ name: 'Acme Robots' }], who_can_see: 'Team' });
    const { body } = await t.get(`/v0/crm/team/notes?entity=${acme}`, person.owner);
    expect(body.notes.find((n: any) => n.body === 'They hired a CFO')).toMatchObject({ author: 'editor', via: 'Claude' });
    expect((await a.use('add_note', { entry: acme, text: 'x', who_can_see: 'me' })).error).toBeTruthy();
    expect((await a.use('add_note', { entry: acme, text: 'x', who_can_see: 'everyone' })).error).toBeTruthy();
    expect((await t.post('/v0/me/assistants', { name: 'x', sees: 'everyone', writes: true }, person.owner)).status).toBe(400);
  });
});

describe('the door', () => {
  it('speaks the newest protocol and the one before it', async () => {
    for (const era of ['auto', 'legacy'] as const) {
      const a = await connect(undefined, { era });
      expect(await a.tools()).toEqual(READS);
      expect(a.client.getInstructions()).toContain('visible to: Everyone.');
    }
  });

  it('a graph for members only needs a key, and says so in its words', async () => {
    await expect(connect(undefined, { app: closed })).rejects.toThrow();
    const a = await connect((await key(person.member, 'everyone')).key, { app: closed });
    expect(await a.use('get_entry', { id: acme })).toMatchObject({ who_can_see: 'All members' });
  });

  it('a key opens nothing else, and nothing else opens it', async () => {
    const auth = { authorization: `Bearer ${(await key(person.owner, 'me', true)).key}` };
    for (const path of ['/v0/server', '/v0/crm/team', '/v0/me', '/v0/admin/users']) expect((await t.get(path, auth)).status).toBe(403);
    expect((await t.post('/v0/me/assistants', { name: 'x', sees: 'me' }, auth)).status).toBe(403);
    const list = { jsonrpc: '2.0', id: 1, method: 'tools/list' };
    expect((await t.post('/mcp', list, person.owner)).status).toBe(403);
    expect((await t.post('/mcp', list, { authorization: `Bearer rbxa_${'0'.repeat(12)}_${'0'.repeat(32)}` })).status).toBe(401);
    expect((await t.post('/mcp', [list, list])).status).toBe(400);
    expect((await t.get('/mcp')).status).toBe(405);
  });

  it('is counted once for each question', async () => {
    const limited = setupApp({ urls, env: 'prod', config: { limits: true } });
    const list = () => limited.post('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'search', arguments: { text: 'Acme' } } }, { accept: 'application/json, text/event-stream' });
    const got = [];
    // A few more than a minute's worth, as the bucket refills while this runs.
    for (let i = 0; i < 135; i++) got.push((await list()).status);
    expect([got.slice(0, 120).every((s) => s === 200), got.at(-1)]).toEqual([true, 429]);
  });
});

describe('connecting one', () => {
  it('is for the account itself, shows the key once, and ends at once', async () => {
    expect((await t.get('/v0/me/assistants')).status).toBe(401);
    expect((await t.post('/v0/me/assistants', { name: 'x', sees: 'team' }, person.member)).status).toBe(403);
    const made = await key(person.member, 'me');
    const a = await connect(made.key);
    await a.tools();
    const listed = (await t.get('/v0/me/assistants', person.member)).body;
    expect(listed[0]).toEqual({ id: made.id, name: 'Claude', sees: 'me', writes: false, from: null, created_at: expect.any(String), last_used_at: expect.any(String) });
    expect(JSON.stringify((await t.get('/v0/me/assistants', person.owner)).body)).not.toContain(made.id);
    expect((await t.del(`/v0/me/assistants/${made.id}`, person.owner)).status).toBe(404);
    expect((await t.del(`/v0/me/assistants/${made.id}`, person.member)).status).toBe(200);
    await expect(a.tools()).rejects.toThrow();
  });
});
