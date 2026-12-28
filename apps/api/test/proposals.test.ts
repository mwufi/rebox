/** Changes an assistant proposes and its person decides on (CONTRACTS §30). */
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { GraphRole, Reach } from '../src/auth.js';
import { createTestDb, DB_NAME } from './global-setup.js';
import { ADMIN, nameClaim, ref, setupApp, uid } from './helpers.js';

const t = setupApp({ urls: createTestDb(`${DB_NAME}_proposals`), env: 'prod' });
const admin = { authorization: `Bearer ${ADMIN}` };
type Auth = Record<string, string>;
const person = {} as Record<GraphRole, Auth>;

const open: Client[] = [];
afterAll(() => Promise.all(open.map((c) => c.close())));
async function assistant(who: Auth, sees: Reach = 'me', writes = true, name = 'Claude') {
  const { key } = (await t.post('/v0/me/assistants', { name, sees, writes }, who)).body;
  const client = new Client({ name: 'test', version: '1' }, { versionNegotiation: { mode: 'legacy' } });
  await client.connect(
    new StreamableHTTPClientTransport(new URL('https://graph.test/mcp'), {
      fetch: async (url, init) => t.app.request(url instanceof URL ? url.href : url, init),
      requestInit: { headers: { authorization: `Bearer ${key}` } },
    }),
  );
  open.push(client);
  return {
    key,
    client,
    tools: async () => (await client.listTools()).tools.map((x) => x.name),
    async use(tool: string, args: Record<string, unknown> = {}): Promise<any> {
      const r = await client.callTool({ name: tool, arguments: args });
      const text = (r.content as { text: string }[])[0]!.text;
      return r.isError ? { error: text } : JSON.parse(text);
    },
  };
}
let claude: Awaited<ReturnType<typeof assistant>>;

beforeAll(async () => {
  for (const role of ['member', 'editor', 'steward', 'owner'] as const) {
    person[role] = { authorization: `Bearer ${(await t.post('/v0/admin/users', { id: role, name: `The ${role}`, role }, admin)).body.token}` };
  }
  claude = await assistant(person.owner);
});

let n = 0;
/** Somebody who works somewhere, as a bot found out. */
async function sarah() {
  const [who, stripe] = [uid('person'), uid('company')];
  n += 1;
  await t.write('public/test', [
    nameClaim(who, `Sarah ${n}`),
    nameClaim(stripe, `Stripe ${n}`),
    { subject: ref(who), predicate: 'worked_at', object: ref(stripe), value: { title: 'Engineer' }, valid_from: '2020-02-01', source_ref: `j:${who}` },
  ]);
  const suggestion = {
    who_can_see: 'everyone',
    why: 'Zen said so',
    new: [{ key: 'tern', kind: 'company', name: `Tern ${n}` }],
    changes: [
      { entry: who, field: 'worked_at', to: stripe, until: '2026-05' },
      { entry: who, field: 'founded', to: 'tern', since: '2026' },
      { entry: 'tern', field: 'description', value: 'Ships birds' },
    ],
  };
  return { who, stripe, tern: `Tern ${n}`, suggestion };
}
const facts = async (id: string, auth?: Auth) => (await t.get(`/v0/entities/${id}`, auth)).body.facts as any[];
const job = async (id: string, auth?: Auth) => (await facts(id, auth)).find((f) => f.predicate === 'worked_at');
/** Search finds names that are nearly the same too. */
const called = async (name: string) => (await t.get(`/v0/search?q=${encodeURIComponent(name)}`)).body.filter((e: any) => e.name === name);
const mine = async (auth: Auth, status = 'open') => (await t.get(`/v0/me/proposals?status=${status}`, auth)).body.proposals as any[];
const at = (id: number, what = '') => `/v0/me/proposals/${id}${what}`;

describe('proposing', () => {
  it('changes nothing, and says what would change', async () => {
    const s = await sarah();
    const said = await claude.use('suggest_changes', s.suggestion);
    expect(said).toMatchObject({
      status: 'waiting for the person',
      who_would_see_it: 'Everyone',
      approve_at: 'https://graph.test/review?tab=assistants',
      changes: [
        { status: 'waiting', field: expect.any(String), value: s.tern },
        { since: '2020-02-01', until: '2026-05-01', value: { title: 'Engineer' }, graph_says_now: { since: '2020-02-01' } },
        { since: '2026-01-01', to: { new: 'tern', name: s.tern } },
        { value: 'Ships birds' },
      ],
    });
    expect((await job(s.who)).valid_to).toBeNull();
    expect(await called(s.tern)).toEqual([]);
    expect((await mine(person.owner))[0]).toMatchObject({ id: said.id, via: 'Claude', who: 'everyone', note: 'Zen said so', changes: [{ needs: [] }, { needs: [] }, { needs: [0] }, { needs: [0] }] });
  });

  it('is seen by nobody but the person it was made for', async () => {
    const s = await sarah();
    const { id } = await claude.use('suggest_changes', s.suggestion);
    for (const who of [person.steward, person.member]) {
      expect((await mine(who)).some((p) => p.id === id)).toBe(false);
      for (const what of ['/approve', '/decline']) expect((await t.post(at(id, what), {}, who)).status).toBe(404);
    }
    expect((await t.get('/v0/suggestions', person.steward)).body.suggestions).toEqual([]);
    expect((await t.get(at(id), { ...person.owner, 'x-rebox-see': 'team' })).status).toBe(403);
    // Another assistant of the same person may see less than this one did.
    const other = await assistant(person.owner, 'team', true, 'Other');
    expect((await other.use('read_suggestions')).suggestions).toBeUndefined();
    expect((await other.use('withdraw_suggestion', { id })).error).toMatch(/no such/);
  });

  it('is only for an assistant that may write, and no assistant approves', async () => {
    const reader = await assistant(person.owner, 'me', false);
    expect((await reader.tools()).filter((x) => /suggest/.test(x))).toEqual([]);
    expect((await claude.tools()).filter((x) => /suggest/.test(x)).sort()).toEqual(['read_suggestions', 'suggest_changes', 'withdraw_suggestion']);
    const s = await sarah();
    const { id } = await claude.use('suggest_changes', s.suggestion);
    expect((await t.post(at(id, '/approve'), {}, { authorization: `Bearer ${claude.key}` })).status).toBe(403);
    // Not from inside either, where its requests come from.
    const [row] = await t.owner<{ id: string }[]>`select id from assistant where account_id = 'owner' order by created_at limit 1`;
    const inside = { role: 'user', viewer: 'owner', graphRole: 'owner', assistant: { id: row!.id, name: 'Claude', sees: 'me', writes: true } } as const;
    const res = await t.app.request(at(id, '/approve'), { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } }, { inside });
    expect(res.status).toBe(403);
    expect((await job(s.who)).valid_to).toBeNull();
  });

  it('refuses what could not be written, and says why', async () => {
    const s = await sarah();
    const about = { who_can_see: 'everyone', why: 'x' };
    const said = async (change: object, more: object = {}) => (await claude.use('suggest_changes', { ...about, changes: [change], ...more })).error;
    expect(await said({ entry: s.who, field: 'worked_at', to: s.stripe })).toMatch(/says this already/);
    expect(await said({ entry: s.who, field: 'headline', value: 'x', action: 'take_back' })).toMatch(/nothing to take back/);
    expect(await said({ entry: s.who, field: 'worked_at', to: s.stripe, action: 'take_back' }, { who_can_see: 'team' })).toMatch(/keeps no such fact/);
    expect(await said({ entry: s.who, field: 'nonsense', value: 1 })).toMatch(/no field called "nonsense"/);
    expect(await said({ entry: s.who, field: 'worked_at', value: 'Stripe' })).toMatch(/is a link/);
    expect(await said({ entry: uid('person'), field: 'headline', value: 'x' })).toMatch(/does not exist/);
    expect(await said({ entry: uid('person'), field: 'headline', value: 'x' }, { who_can_see: 'me' })).toMatch(/does not exist/);
    expect((await mine(person.owner)).filter((p) => p.note === 'x')).toEqual([]);
  });

  it('takes the place of an earlier one, or is taken back', async () => {
    const s = await sarah();
    const first = await claude.use('suggest_changes', s.suggestion);
    const second = await claude.use('suggest_changes', { ...s.suggestion, changes: s.suggestion.changes.slice(0, 1), new: [], replaces: first.id });
    expect(second.id).toBeGreaterThan(first.id);
    expect((await t.post(at(first.id, '/approve'), {}, person.owner)).body.message).toMatch(/took this back/);
    expect(await claude.use('withdraw_suggestion', { id: second.id })).toEqual({ id: second.id, status: 'withdrawn' });
    expect((await mine(person.owner)).some((p) => [first.id, second.id].includes(p.id))).toBe(false);
  });

  it('is about the entry that is here when a new thing turns out to be one, and points out a name that is taken', async () => {
    const s = await sarah();
    const here = uid('company');
    await t.write('public/test', [nameClaim(here, `Here ${n}`), { subject: ref(here), predicate: 'domain', value: `here${n}.example`, source_ref: `d:${here}` }]);
    const about = { who_can_see: 'everyone', why: 'x' };
    const bound = await claude.use('suggest_changes', { ...about, new: [{ key: 'h', kind: 'company', name: 'Here Inc' }], changes: [{ entry: 'h', field: 'domain', value: `here${n}.example` }, { entry: s.who, field: 'founded', to: 'h' }] });
    // Its website is known already, so nothing is left to say about it.
    expect(bound.error).toMatch(/says this already/);
    const named = await claude.use('suggest_changes', { ...about, new: [{ key: 'h', kind: 'company', name: `Here ${n}` }], changes: [{ entry: s.who, field: 'founded', to: 'h' }] });
    expect(named.entries_with_the_same_name).toMatchObject([{ id: here }]);
  });
});

describe('deciding', () => {
  it('publishes all of it as the person, who can undo it in one go', async () => {
    const s = await sarah();
    const { id } = await claude.use('suggest_changes', s.suggestion);
    const done = (await t.post(at(id, '/approve'), {}, person.owner)).body;
    expect(done).toMatchObject({ published: true, action: expect.any(String), entities: { tern: expect.stringMatching(/^rbx:company:/) }, proposal: { status: 'decided' } });
    expect(await job(s.who)).toMatchObject({ valid_from: expect.stringMatching(/^2020-02-01/), valid_to: expect.stringMatching(/^2026-05-01/), value: { title: 'Engineer' }, by: { id: 'owner' } });
    expect((await facts(done.entities.tern)).find((f) => f.predicate === 'description').value).toBe('Ships birds');
    expect((await t.get(`/v0/entities/${s.who}/history`)).body.events[0]).toMatchObject({ type: 'edit', by: { id: 'owner' }, via: 'Claude', note: 'Zen said so' });
    expect((await t.post(at(id, '/approve'), {}, person.owner)).status).toBe(409);
    expect((await t.post(`/v0/edits/${done.action}/undo`, {}, person.owner)).status).toBe(200);
    expect((await job(s.who)).valid_to).toBeNull();
    expect((await t.get(`/v0/entities/${done.entities.tern}`)).status).toBe(404);
  });

  it('publishes some, brings along the new thing they name, and later adds to that same thing', async () => {
    const s = await sarah();
    const { id } = await claude.use('suggest_changes', s.suggestion);
    const one = (await t.post(at(id, '/approve'), { changes: [2] }, person.owner)).body;
    expect(one.proposal).toMatchObject({ status: 'open', changes: [{ status: 'approved' }, { status: 'open' }, { status: 'approved' }, { status: 'open', needs: [] }] });
    expect((await job(s.who)).valid_to).toBeNull();
    expect((await claude.use('read_suggestions')).suggestions[0].changes.map((c: any) => c.status)).toEqual(['approved', 'waiting', 'approved', 'waiting']);
    expect((await t.post(at(id, '/approve'), { changes: [2] }, person.owner)).status).toBe(409);
    expect((await claude.use('withdraw_suggestion', { id: 999999 })).error).toMatch(/no such/);
    const two = (await t.post(at(id, '/approve'), { changes: [3] }, person.owner)).body;
    expect((await facts(one.entities.tern)).find((f) => f.predicate === 'description').value).toBe('Ships birds');
    expect(two.proposal.status).toBe('open');
    expect((await t.post(at(id, '/decline'), {}, person.owner)).body).toMatchObject({ status: 'decided', changes: [{}, { status: 'declined' }, {}, {}] });
    expect((await job(s.who)).valid_to).toBeNull();
    expect(await called(s.tern)).toHaveLength(1);
  });

  it('declines what is about a new thing together with it', async () => {
    const s = await sarah();
    const { id } = await claude.use('suggest_changes', s.suggestion);
    const left = (await t.post(at(id, '/decline'), { changes: [0] }, person.owner)).body;
    expect(left.changes.map((c: any) => c.status)).toEqual(['declined', 'open', 'declined', 'declined']);
  });

  it('writes once when asked twice at the same moment', async () => {
    const s = await sarah();
    const { id } = await claude.use('suggest_changes', s.suggestion);
    const both = await Promise.all([1, 2].map(() => t.post(at(id, '/approve'), {}, person.owner)));
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await called(s.tern)).toHaveLength(1);
  });

  it('stays open when it cannot be written', async () => {
    const s = await sarah();
    const { id } = await claude.use('suggest_changes', s.suggestion);
    await t.owner`update proposal set changes = jsonb_set(changes, '{changes,1,predicate}', '"gone_field"') where id = ${id}`;
    expect((await t.post(at(id, '/approve'), {}, person.owner)).status).toBe(400);
    expect((await t.post(at(id, '/approve'), { changes: [2] }, person.owner)).status).toBe(200);
  });

  it('adds to an entry that somebody made in the meantime', async () => {
    const s = await sarah();
    const web = `late${n}.example`;
    const { id } = await claude.use('suggest_changes', { ...s.suggestion, changes: [...s.suggestion.changes, { entry: 'tern', field: 'domain', value: web }] });
    const late = uid('company');
    await t.write('public/test', [nameClaim(late, `Late ${n}`), { subject: ref(late), predicate: 'domain', value: web, source_ref: `d:${late}` }]);
    const done = (await t.post(at(id, '/approve'), {}, person.owner)).body;
    expect(done.entities.tern).toBe(late);
    expect((await t.get(`/v0/entities/${late}`)).body.name).toBe(`Late ${n}`);
  });

  it.each(['team', 'me'] as const)('keeps what is for %s there', async (space) => {
    const s = await sarah();
    const { id } = await claude.use('suggest_changes', { ...s.suggestion, who_can_see: space });
    const done = (await t.post(at(id, '/approve'), {}, person.owner)).body;
    expect(done.entities.tern).toMatch(/^local:company:/);
    expect((await job(s.who, person.owner)).valid_to).toMatch(/^2026-05-01/);
    expect((await job(s.who)).valid_to).toBeNull();
    expect((await job(s.who, person.editor)).valid_to === null).toBe(space === 'me');
    expect((await t.get(`/v0/entities/${done.entities.tern}`, person.member)).status).toBe(404);
  });

  it('goes to a steward when the person may only suggest', async () => {
    const s = await sarah();
    const theirs = await assistant(person.member);
    const { id } = await theirs.use('suggest_changes', s.suggestion);
    expect((await t.post(at(id, '/approve'), { changes: [2] }, person.member)).body).toMatchObject({ published: false, proposal: { status: 'open' } });
    const [filed] = (await t.get('/v0/suggestions', person.steward)).body.suggestions;
    expect(filed).toMatchObject({ author: { id: 'member' }, via: 'Claude', changes: [{ value: s.tern }, { predicate: 'founded' }] });
    // The company is not there yet, and must not be made twice.
    expect((await t.post(at(id, '/approve'), { changes: [3] }, person.member)).body.message).toMatch(/a steward has not accepted it/);
    const { entities } = (await t.post(`/v0/suggestions/${filed.id}/accept`, {}, person.steward)).body;
    expect((await t.get(`/v0/entities/${s.who}/history`)).body.events[0]).toMatchObject({ by: { id: 'member' }, via: 'Claude', approved_by: { id: 'steward' } });
    expect((await t.post(at(id, '/approve'), { changes: [3] }, person.member)).status).toBe(200);
    const [rest] = (await t.get('/v0/suggestions', person.steward)).body.suggestions;
    expect(rest.changes).toMatchObject([{ subject: { id: entities.tern }, value: 'Ships birds' }]);
  });

  it('is gone with an entry that is taken down', async () => {
    const s = await sarah();
    const { id } = await claude.use('suggest_changes', s.suggestion);
    expect((await t.post(`/v0/entities/${s.who}/remove`, { reason: 'asked' }, person.owner)).status).toBe(200);
    expect((await t.get(at(id), person.owner)).status).toBe(404);
  });

  it('hides what was for the team from somebody who has left it', async () => {
    const s = await sarah();
    const theirs = await assistant(person.editor);
    const { id } = await theirs.use('suggest_changes', { ...s.suggestion, who_can_see: 'team' });
    await t.patch('/v0/admin/users/editor', { role: 'member' }, admin);
    expect(await mine(person.editor)).toEqual([]);
    expect((await t.post(at(id, '/approve'), {}, person.editor)).status).toBe(403);
    await t.patch('/v0/admin/users/editor', { role: 'editor' }, admin);
  });
});
