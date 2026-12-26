import { createHash } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import type { GraphRole } from '../src/auth.js';
import { MEMBER_LIMITS } from '../src/writer.js';
import { ADMIN, nameClaim, ref, setupApp, uid } from './helpers.js';

const t = setupApp({ env: 'prod' });
const admin = { authorization: `Bearer ${ADMIN}` };
const tag = `${process.pid}`;
type Auth = Record<string, string>;

async function account(name: string, role: GraphRole): Promise<{ id: string; auth: Auth }> {
  const id = `${name.toLowerCase()}_${tag}`;
  const r = await t.post('/v0/admin/users', { id, name, role }, admin);
  expect(r.status).toBe(201);
  return { id, auth: { authorization: `Bearer ${r.body.token}` } };
}
async function ok<T = any>(r: Promise<{ status: number; body: T }>, status = 200): Promise<T> {
  const { status: got, body } = await r;
  expect([got, body]).toEqual([status, body]);
  return body;
}

let ana: Awaited<ReturnType<typeof account>>;
let ben: typeof ana;
let mia: typeof ana;
let deals: any;
let sector: any;
const T = '/v0/crm/team';

beforeAll(async () => {
  ana = await account('Ana', 'steward');
  ben = await account('Ben', 'editor');
  mia = await account('Mia', 'member');
  const s = await ok(t.post(`${T}/templates`, { template: 'deal-flow' }, ana.auth), 201);
  deals = s.pipelines.find((p: any) => p.name === 'Deals');
  sector = await ok(t.post(`${T}/fields`, { kind: 'company', name: `Sector ${tag}`, type: 'select', options: [{ label: 'AI' }, { label: 'Bio' }] }, ana.auth), 201);
});

const company = (name: string, domain?: string, more = {}) => ({ kind: 'company', name, ...(domain ? { keys: { domain } } : {}), ...more });

describe('the space', () => {
  it('is for editors and up; fields and pipelines are for stewards', async () => {
    expect((await t.get(T, mia.auth)).status).toBe(403);
    expect((await t.get(T)).status).toBe(401);
    expect((await t.get('/v0/crm/other', ana.auth)).status).toBe(404);
    const s = await ok(t.get(T, ben.auth));
    expect(s).toMatchObject({ space: 'team', can_manage: false, currency: 'USD' });
    expect(s.people.map((p: any) => p.id)).toEqual(expect.arrayContaining([ana.id, ben.id]));
    expect(s.people.map((p: any) => p.id)).not.toContain(mia.id);
    expect((await t.post(`${T}/fields`, { kind: 'company', name: 'x', type: 'text' }, ben.auth)).status).toBe(403);
    expect((await t.del(`${T}/pipelines/${deals.id}`, ben.auth)).status).toBe(403);
  });

  it('applying a template twice adds nothing', async () => {
    const before = await ok(t.get(T, ana.auth));
    const after = await ok(t.post(`${T}/templates`, { template: 'deal-flow' }, ana.auth), 201);
    expect(after.pipelines.length).toBe(before.pipelines.length);
    expect(after.fields.length).toBe(before.fields.length);
  });

  it('a stage with cards cannot be removed, an empty one can', async () => {
    const p = await ok(t.post(`${T}/pipelines`, { name: `Hiring ${tag}`, kind: 'person' }, ana.auth), 201);
    expect(p.stages.map((x: any) => x.name)).toEqual(['To do', 'In progress', 'Done']);
    const who = await ok(t.post(`${T}/entries`, { kind: 'person', name: `Cand ${tag}` }, ana.auth), 201);
    await ok(t.post(`${T}/pipelines/${p.id}/cards`, { entity: who.id }, ana.auth), 201);
    const refused = await t.patch(`${T}/pipelines/${p.id}`, { stages: p.stages.slice(1) }, ana.auth);
    expect([refused.status, refused.body.message]).toEqual([409, 'To do still has cards; move them to another stage first']);
    const kept = await ok(t.patch(`${T}/pipelines/${p.id}`, { stages: [p.stages[2], { ...p.stages[0], name: 'New' }] }, ana.auth));
    expect(kept.stages.map((x: any) => x.name)).toEqual(['Done', 'New']);
    await ok(t.del(`${T}/pipelines/${p.id}`, ana.auth));
    expect((await t.get(`${T}/pipelines/${p.id}/cards`, ana.auth)).status).toBe(404);
  });
});

describe('names', () => {
  it('are one line', async () => {
    const f = await ok(t.post(`${T}/fields`, { kind: 'company', name: ` Two\nlines\u202f\u0007${tag} `, type: 'select', options: [{ label: 'A\r\nB' }] }, ana.auth), 201);
    expect([f.name, f.options[0].label]).toEqual([`Two lines ${tag}`, 'A B']);
    const p = await ok(t.post(`${T}/pipelines`, { name: `Pipe\t${tag}`, kind: 'company', stages: [{ name: 'To\u0000do' }] }, ana.auth), 201);
    expect([p.name, p.stages[0].name]).toEqual([`Pipe ${tag}`, 'To do']);
    expect((await t.patch(`${T}/fields/${f.id}`, { name: '\n\u0007' }, ana.auth)).status).toBe(400);
    await ok(t.del(`${T}/pipelines/${p.id}`, ana.auth));
    await ok(t.del(`${T}/fields/${f.id}`, ana.auth));
  });
});

describe("a member's own space", () => {
  it('has room for so much; an editor is not counted', async () => {
    const was = MEMBER_LIMITS.crmBytes;
    const me = '/v0/crm/me';
    const eve = await account('Eve', 'member');
    const { id } = await ok(t.post(`${me}/entries`, company(`Room ${tag}`), eve.auth), 201);
    const note = await ok(t.post(`${me}/notes`, { body: Array.from({ length: 4000 }, () => Math.random().toString(36)).join(' ').slice(0, 45_000), entries: [id] }, eve.auth), 201);
    const add = (who = eve) =>
      Promise.all([
        t.post(`${me}/notes`, { body: 'hi', entries: [id] }, who.auth),
        t.patch(`${me}/notes/${note.id}`, { body: 'hi' }, who.auth),
        t.post(`${me}/tasks`, { title: 'hi' }, who.auth),
        t.post(`${me}/fields`, { kind: 'company', name: 'Hi', type: 'text' }, who.auth),
        t.post(`${me}/pipelines`, { name: 'Hi', kind: 'company' }, who.auth),
        t.post(`${me}/templates`, { template: 'deal-flow' }, who.auth),
        t.post(`${me}/entries`, company('Hi'), who.auth),
        t.post(`${me}/imports`, { kind: 'company', mapping: [{ to: 'name' }] }, who.auth),
      ]);
    try {
      MEMBER_LIMITS.crmBytes = 20_000;
      expect((await add()).map((r) => r.status)).toEqual(Array(8).fill(409));
      expect((await t.get(me, eve.auth)).status).toBe(200);
      await ok(t.del(`${me}/notes/${note.id}`, eve.auth));
      await ok(t.post(`${me}/tasks`, { title: 'hi' }, eve.auth), 201);
      MEMBER_LIMITS.crmBytes = 0;
      expect((await t.post(`${me}/tasks`, { title: 'hi' }, eve.auth)).body.message).toMatch(/^your own space is full/);
      await ok(t.post(`${me}/tasks`, { title: 'hi' }, ben.auth), 201);
      await ok(t.post(`${T}/tasks`, { title: 'hi' }, ben.auth), 201);
      await ok(t.post(`${me}/entries/remove`, { ids: [id] }, eve.auth));
    } finally {
      MEMBER_LIMITS.crmBytes = was;
    }
  });
});

describe('entries', () => {
  it('a character the database cannot keep is a 400', async () => {
    const { id } = await ok(t.post(`${T}/entries`, company(`Nul ${tag}`), ana.auth), 201);
    expect((await t.post(`${T}/notes`, { body: 'a\0b', entries: [id] }, ana.auth)).status).toBe(400);
  });

  it('finds the public entity behind a domain instead of making another', async () => {
    const id = uid('company');
    await t.write('public/test', [nameClaim(id, 'Stripe Test'), { subject: ref(id), predicate: 'domain', value: `stripe${tag}.com`, source_ref: 'd' }]);
    const made = await ok(t.post(`${T}/entries`, company('stripe', `https://www.stripe${tag}.com/jobs`), ben.auth), 201);
    expect(made).toEqual({ id, created: false, added: true });
    expect(await ok(t.post(`${T}/entries`, company('Stripe', `stripe${tag}.com`), ana.auth))).toEqual({ id, created: false, added: false });
    // The team's spelling does not replace the public name, and nothing public was written.
    expect((await ok(t.get(`/v0/entities/${id}`, ben.auth))).name).toBe('Stripe Test');
    const layers = await t.owner<{ layer_id: string }[]>`select distinct layer_id from claim where subject = ${id}`;
    expect(layers.map((l) => l.layer_id)).toEqual(['public/test']);
  });

  it('makes a private one that nobody outside the team can see', async () => {
    const word = `Stealthco${tag}`;
    const made = await ok(t.post(`${T}/entries`, company(word, `stealth${tag}.io`, { owner: ben.id, values: { [sector.id]: 'AI' } }), ana.auth), 201);
    expect(made.id).toMatch(/^local:company:t-/);
    expect((await ok(t.get(`/v0/search?q=${word}`, ben.auth))).results?.length ?? 1).toBeGreaterThan(0);
    for (const auth of [mia.auth, undefined]) {
      expect((await t.get(`/v0/entities/${made.id}`, auth)).status).toBe(404);
      expect(JSON.stringify((await t.get(`/v0/search?q=${word}`, auth)).body)).not.toContain(made.id);
      expect((await ok(t.post('/v0/query', { find: 'company', where: [{ name: word }] }, auth))).results).toEqual([]);
    }
    const panel = await ok(t.get(`${T}/entries/${made.id}`, ben.auth));
    expect(panel).toMatchObject({ in_space: true, owner: ben.id, values: { [sector.id]: sector.options[0].id } });
  });

  it('two people adding the same company at once make one', async () => {
    const body = company(`Race ${tag}`, `race${tag}.com`);
    const made = await Promise.all([ana, ben, ana, ben].map((p) => t.post(`${T}/entries`, body, p.auth)));
    expect(new Set(made.map((m) => m.body.id)).size).toBe(1);
    expect(made.filter((m) => m.body.added).length).toBe(1);
  });

  it('an outsider cannot work out its id, not even from an entry of their own', async () => {
    const body = company(`Guess ${tag}`, `guess${tag}.com`);
    const team = await ok(t.post(`${T}/entries`, body, ana.auth), 201);
    const own = await ok(t.post('/v0/crm/me/entries', body, mia.auth), 201);
    const suffix = (id: string) => id.split('-').at(-1);
    expect(suffix(own.id)).not.toBe(suffix(team.id));
    expect(suffix(team.id)).not.toBe(createHash('sha256').update(`company|domain|guess${tag}.com`).digest('hex').slice(0, 20));
  });

  it("does not use a teammate's personal entry for a team one", async () => {
    const mine = await ok(t.post('/v0/crm/me/entries', company(`Private ${tag}`, `secret${tag}.dev`), ana.auth), 201);
    expect(mine.id).toMatch(/^local:company:u/);
    const team = await ok(t.post(`${T}/entries`, company(`Shared ${tag}`, `secret${tag}.dev`), ana.auth), 201);
    expect(team.id).toMatch(/^local:company:t-/);
    expect((await t.post(`${T}/notes`, { body: 'hi', entries: [mine.id] }, ana.auth)).status).toBe(400);
    expect((await t.get(`/v0/crm/me/entries/${mine.id}`, ben.auth)).status).toBe(404);
  });

  it('becomes the public entity once one appears with the same key', async () => {
    const made = await ok(t.post(`${T}/entries`, company(`Later ${tag}`, `later${tag}.com`, { owner: ben.id, values: { [sector.id]: 'Bio' } }), ana.auth), 201);
    await ok(t.post(`${T}/notes`, { type: 'call', body: 'Met them', entries: [made.id] }, ben.auth), 201);
    const card = await ok(t.post(`${T}/pipelines/${deals.id}/cards`, { entity: made.id }, ana.auth), 201);
    const pub = uid('company');
    await t.write('public/test', [nameClaim(pub, 'Later Inc'), { subject: ref(pub), predicate: 'domain', value: `later${tag}.com`, source_ref: 'd' }]);
    await t.owner`update crm_space set reconciled_at = null`;
    const panel = await ok(t.get(`${T}/entries/${made.id}`, ana.auth));
    expect(panel).toMatchObject({ id: pub, owner: ben.id, values: { [sector.id]: sector.options[1].id } });
    expect(panel.notes[0]).toMatchObject({ type: 'call', author: ben.id });
    expect(panel.cards.map((c: any) => c.id)).toEqual([card.id]);
    expect(panel.known_by).toEqual([{ account: ben.id, strength: null, context: null, touches: 1, last_at: panel.notes[0].happened_at }]);
    // The merge is the team's own business.
    expect(JSON.stringify((await t.get(`/v0/entities/${pub}`)).body)).not.toContain('local:');
  });

  it('removes an entry with what was kept about it', async () => {
    const made = await ok(t.post(`${T}/entries`, company(`Gone ${tag}`, `gone${tag}.com`), ana.auth), 201);
    await ok(t.post(`${T}/notes`, { body: 'x', entries: [made.id] }, ana.auth), 201);
    expect(await ok(t.post(`${T}/entries/remove`, { ids: [made.id] }, ben.auth))).toEqual({ deleted: 1 });
    expect((await t.get(`${T}/entries/${made.id}`, ana.auth)).status).toBe(404);
    expect((await t.owner`select 1 from claim where subject = ${made.id}`).length).toBe(0);
  });

  it('says what is wrong with a value', async () => {
    const bad = async (body: unknown) => (await t.post(`${T}/entries`, body, ben.auth)).body.details[0].message;
    expect(await bad(company('x', 'not a domain'))).toBe('"not a domain" is not a valid Domain');
    expect(await bad(company(`Bad ${tag}`, undefined, { values: { [sector.id]: 'Space' } }))).toContain('"Space" is not an option');
    expect(await bad(company(`Bad ${tag}`, undefined, { owner: mia.id }))).toBe('owner: is not someone in this space');
  });
});

describe('a pipeline', () => {
  const add = (body: object, who = ben) => ok(t.post(`${T}/pipelines/${deals.id}/cards`, body, who.auth), 201);
  let one: string;
  beforeAll(async () => {
    one = (await ok(t.post(`${T}/entries`, company(`Board ${tag}`, `board${tag}.com`), ben.auth), 201)).id;
  });

  it('holds the same company twice, once per round', async () => {
    const seed = await add({ entity: one, title: 'Seed', value: 2_000_000 });
    const a = await add({ entity: one, title: 'Series A', value: 12_000_000, stage: deals.stages[1].id, owner: ana.id });
    const b = await ok(t.get(`${T}/pipelines/${deals.id}/cards`, ana.auth));
    const mine = b.cards.filter((c: any) => c.entity.id === one);
    expect(mine.map((c: any) => [c.title, c.stage_id, c.owner])).toEqual([['Seed', deals.stages[0].id, ben.id], ['Series A', deals.stages[1].id, ana.id]]);
    expect(b.stages.find((s: any) => s.id === deals.stages[1].id)).toMatchObject({ count: 1, total: 12_000_000 });
    const only = await ok(t.get(`${T}/pipelines/${deals.id}/cards?owner=${ana.id}`, ana.auth));
    expect(only.cards.map((c: any) => c.id)).toContain(a.id);
    expect(only.cards.map((c: any) => c.id)).not.toContain(seed.id);
  });

  it('keeps the order people drag cards into', async () => {
    const p = await ok(t.post(`${T}/pipelines`, { name: `Order ${tag}`, kind: 'company' }, ana.auth), 201);
    const ids: string[] = [];
    for (const title of ['a', 'b', 'c', 'd']) ids.push((await ok(t.post(`${T}/pipelines/${p.id}/cards`, { entity: one, title }, ana.auth), 201)).id);
    const [a, b, c, d] = ids as [string, string, string, string];
    const [todo, doing] = p.stages;
    const order = async () => (await ok(t.get(`${T}/pipelines/${p.id}/cards`, ana.auth))).cards.map((x: any) => `${x.title}${x.stage_id === todo.id ? '' : '*'}`).join(' ');
    const move = (ids: string[], patch: object) => ok(t.patch(`${T}/cards`, { ids, patch }, ben.auth));
    expect(await order()).toBe('d c b a');
    await move([d], { before: a });
    expect(await order()).toBe('c b d a');
    await move([c], { before: null });
    expect(await order()).toBe('b d a c');
    await move([b, c], { stage: doing.id });
    await move([a], { stage: doing.id, before: null });
    expect(await order()).toMatch(/^d (b\* c\*|c\* b\*) a\*$/);
    // Always between the same two: positions never run out of room.
    for (let i = 0; i < 60; i++) await move([i % 2 ? b : c], { before: a });
    expect(await order()).toBe('d c* b* a*');
    expect((await t.patch(`${T}/cards`, { ids: [a], patch: { stage: deals.stages[0].id } }, ben.auth)).status).toBe(400);
  });

  it('records each change', async () => {
    const card = await add({ entity: one, title: 'Log' });
    await ok(t.patch(`${T}/cards`, { ids: [card.id], patch: { stage: deals.stages[2].id, value: 5, owner: ana.id } }, ana.auth));
    const { events } = await ok(t.get(`${T}/activity?entity=${one}`, ben.auth));
    const of = events.filter((e: any) => e.card === card.id).map((e: any) => e.verb);
    expect(of.sort()).toEqual(['card_added', 'card_moved', 'card_owner', 'card_value']);
    expect(await ok(t.post(`${T}/cards/remove`, { ids: [card.id] }, ben.auth))).toEqual({ deleted: 1, restorable: true });
  });
});

describe('notes, tasks and ties', () => {
  let who: string;
  beforeAll(async () => {
    who = (await ok(t.post(`${T}/entries`, { kind: 'person', name: `Dana ${tag}` }, ana.auth), 201)).id;
  });

  it('the newest one that has happened is the last touch', async () => {
    const touch = async () => (await ok(t.get(`${T}/entries/${who}`, ana.auth))).last_touch;
    expect(await touch()).toBeNull();
    const old = await ok(t.post(`${T}/notes`, { type: 'meeting', body: 'Coffee', happened_at: '2024-02-01', entries: [who] }, ana.auth), 201);
    await ok(t.post(`${T}/notes`, { type: 'meeting', body: 'Planned', happened_at: '2099-01-01', entries: [who] }, ben.auth), 201);
    expect(await touch()).toEqual({ at: '2024-02-01T00:00:00.000Z', by: ana.id });
    await ok(t.patch(`${T}/notes/${old.id}`, { happened_at: '2024-03-01', body: 'Coffee!' }, ana.auth));
    expect((await touch()).at).toBe('2024-03-01T00:00:00.000Z');
    const ben2 = await ok(t.post(`${T}/notes`, { body: 'By Ben', happened_at: '2023-01-01', entries: [who] }, ben.auth), 201);
    expect((await t.patch(`${T}/notes/${old.id}`, { body: 'mine now' }, ben.auth)).status).toBe(403);
    await ok(t.del(`${T}/notes/${ben2.id}`, ana.auth));
    await ok(t.del(`${T}/notes/${old.id}`, ana.auth));
    expect(await touch()).toBeNull();
  });

  it('pages through notes', async () => {
    for (let i = 1; i <= 5; i++) await ok(t.post(`${T}/notes`, { body: `n${i}`, happened_at: `2020-01-0${i}`, entries: [who] }, ana.auth), 201);
    const seen: string[] = [];
    let cursor = '';
    do {
      const page = await ok(t.get(`${T}/notes?entity=${who}&limit=2${cursor && `&cursor=${cursor}`}`, ben.auth));
      seen.push(...page.notes.map((n: any) => n.body));
      cursor = page.next ?? '';
    } while (cursor);
    expect(seen.filter((b) => /^n\d/.test(b))).toEqual(['n5', 'n4', 'n3', 'n2', 'n1']);
  });

  it('a task belongs to its writer unless given to someone', async () => {
    const mine = await ok(t.post(`${T}/tasks`, { title: 'Follow up', due_on: '2026-01-02', entries: [who] }, ben.auth), 201);
    expect(mine).toMatchObject({ assignee: ben.id, due_on: '2026-01-02', done_at: null });
    const given = await ok(t.post(`${T}/tasks`, { title: 'Call', assignee: ana.id }, ben.auth), 201);
    expect((await t.post(`${T}/tasks`, { title: 'x', assignee: mia.id }, ben.auth)).status).toBe(400);
    expect((await ok(t.get(`${T}/tasks?assignee=${ana.id}`, ana.auth))).tasks.map((x: any) => x.id)).toContain(given.id);
    expect((await ok(t.patch(`${T}/tasks/${mine.id}`, { done: true }, ana.auth))).done_at).toBeTruthy();
    expect((await ok(t.get(`${T}/tasks`, ben.auth))).tasks.map((x: any) => x.id)).not.toContain(mine.id);
    expect((await ok(t.patch(`${T}/tasks/${mine.id}`, { done: false, due_on: null }, ana.auth)))).toMatchObject({ done_at: null, due_on: null });
    await ok(t.del(`${T}/tasks/${given.id}`, ana.auth));
  });

  it('says who knows someone', async () => {
    await ok(t.put(`${T}/entries/${who}/tie`, { strength: 3, context: 'College' }, ben.auth));
    const { known_by } = await ok(t.put(`${T}/entries/${who}/tie`, { strength: 1 }, ana.auth));
    expect(known_by.slice(0, 2).map((k: any) => [k.account, k.strength, k.context])).toEqual([[ben.id, 3, 'College'], [ana.id, 1, null]]);
    expect((await ok(t.put(`${T}/entries/${who}/tie`, { strength: 0 }, ben.auth))).known_by.map((k: any) => k.account)).toEqual([ana.id]);
  });
});

describe('only me', () => {
  it('is its own space, invisible to everyone else', async () => {
    const field = await ok(t.post('/v0/crm/me/fields', { kind: 'person', name: 'Gift ideas', type: 'text' }, mia.auth), 201);
    const p = await ok(t.post('/v0/crm/me/entries', { kind: 'person', name: `Aunt ${tag}`, values: { [field.id]: 'Tea' } }, mia.auth), 201);
    await ok(t.post('/v0/crm/me/tasks', { title: 'Buy tea', entries: [p.id] }, mia.auth), 201);
    expect((await ok(t.get(`/v0/crm/me/entries/${p.id}`, mia.auth))).values).toEqual({ [field.id]: 'Tea' });
    expect((await t.get(`${T}/entries/${p.id}`, ana.auth)).status).toBe(404);
    expect(JSON.stringify(await ok(t.get(T, ana.auth)))).not.toContain('Gift ideas');
    expect((await ok(t.get('/v0/crm/me', ana.auth))).fields).toEqual([]);
    expect((await t.patch(`/v0/crm/me/fields/${field.id}`, { name: 'x' }, ana.auth)).status).toBe(404);
  });
});

describe('team filters in a query', () => {
  let ids: Record<'a' | 'b' | 'c', string>;
  let score: any;
  let pipe: any;
  const names = (r: any) => r.results.map((x: any) => x.name);
  const q = (where: unknown[], more: object = {}, who = ben) => t.post('/v0/query', { find: 'company', where: [{ name: `Crmq${tag}` }, ...where], ...more }, who.auth);
  beforeAll(async () => {
    score = await ok(t.post(`${T}/fields`, { kind: 'company', name: `Score ${tag}`, type: 'number' }, ana.auth), 201);
    pipe = await ok(t.post(`${T}/pipelines`, { name: `Q ${tag}`, kind: 'company' }, ana.auth), 201);
    ids = { a: uid('company'), b: uid('company'), c: uid('company') };
    await t.write('public/test', [nameClaim(ids.a, `Crmq${tag} A`), nameClaim(ids.b, `Crmq${tag} B`), nameClaim(ids.c, `Crmq${tag} C`), { subject: ref(ids.a), predicate: 'headcount', value: 10, source_ref: 'h' }]);
    await ok(t.patch(`${T}/entries/${ids.a}`, { owner: ana.id, values: { [score.id]: 9, [sector.id]: 'AI' } }, ben.auth));
    await ok(t.patch(`${T}/entries/${ids.b}`, { values: { [score.id]: 10, [sector.id]: 'Bio' } }, ben.auth));
    await ok(t.post(`${T}/pipelines/${pipe.id}/cards`, { entity: ids.a, stage: pipe.stages[1].id }, ben.auth), 201);
    await ok(t.post(`${T}/notes`, { type: 'call', body: 'hi', happened_at: '2025-06-01', entries: [ids.b] }, ben.auth), 201);
  });

  it('filters by pipeline, stage, owner, field and last contact', async () => {
    const is = async (crm: object) => names(await ok(q([{ crm }]))).map((n: string) => n.slice(-1)).join('');
    expect(await is({ pipeline: pipe.id })).toBe('A');
    expect(await is({ pipeline: pipe.id, not: true })).toBe('BC');
    expect(await is({ pipeline: pipe.id, stages: [pipe.stages[0].id] })).toBe('');
    expect(await is({ tracked: true })).toBe('AB');
    expect(await is({ tracked: false })).toBe('C');
    expect(await is({ owner: ana.id })).toBe('A');
    expect(await is({ owner: null })).toBe('B');
    expect(await is({ field: score.id, gte: 10 })).toBe('B');
    expect(await is({ field: sector.id, in: [sector.options[0].id] })).toBe('A');
    expect(await is({ field: score.id, empty: true })).toBe('C');
    expect(await is({ field: score.id, empty: false })).toBe('AB');
    expect(await is({ touched_since: '2025-01-01' })).toBe('B');
    expect(await is({ touched_since: '2025-01-01', not: true })).toBe('A');
  });

  it('works together with facts, and on its own', async () => {
    expect(names(await ok(q([{ attr: { predicate: 'headcount', gte: 5 } }, { crm: { pipeline: pipe.id } }])))).toEqual([`Crmq${tag} A`]);
    const alone = await ok(t.post('/v0/query', { find: 'company', where: [{ crm: { pipeline: pipe.id } }], count: true }, ben.auth));
    expect([names(alone), alone.count, alone.results[0].reasons]).toEqual([[`Crmq${tag} A`], 1, [`in Q ${tag}`]]);
    const without = await ok(t.post('/v0/query', { find: 'company', where: [{ crm: { pipeline: pipe.id, not: true } }], limit: 200 }, ben.auth));
    expect(without.results.map((r: any) => r.id)).not.toContain(ids.a);
  });

  it('a field or pipeline of one space is unknown in the other', async () => {
    const mine = await ok(t.post('/v0/crm/me/fields', { kind: 'company', name: `Mine ${tag}`, type: 'number' }, ben.auth), 201);
    await ok(q([{ crm: { space: 'me', field: mine.id, empty: true } }], { columns: [{ space: 'me', crm: mine.id }] }));
    for (const [where, more] of [
      [[{ crm: { field: mine.id, empty: true } }], {}],
      [[{ crm: { space: 'me', field: score.id, empty: true } }], {}],
      [[{ crm: { space: 'me', pipeline: pipe.id } }], {}],
      [[], { columns: [{ crm: mine.id }] }],
      [[], { sort: { space: 'me', crm: score.id } }],
    ] as const) {
      const r = await q([...where], more);
      expect([r.status, r.body.details?.[0].message]).toEqual([400, expect.stringMatching(/^no such (field|pipeline)$/)]);
    }
  });

  it('returns team columns and sorts by them', async () => {
    const columns = [{ predicate: 'headcount' }, { crm: score.id }, { crm: 'owner' }, { crm: 'pipelines' }, { crm: 'last_touch' }];
    const r = await ok(q([], { columns, sort: { crm: score.id, order: 'desc' } }));
    expect(names(r).map((n: string) => n.slice(-1))).toEqual(['B', 'A', 'C']);
    const a = r.results[1].cells;
    expect(a.headcount.items[0].value).toBe(10);
    expect(a[`crm:${score.id}`].items).toEqual([{ value: 9, source: 'crm' }]);
    expect(a['crm:owner'].items[0].value).toBe(ana.id);
    expect(a['crm:pipelines'].items[0].value).toMatchObject({ pipeline: pipe.id, stage: pipe.stages[1].id });
    expect(r.results[2].cells).toEqual({});
    const first = await ok(q([], { sort: { crm: sector.id }, limit: 1 }));
    const second = await ok(q([], { sort: { crm: sector.id }, limit: 2, cursor: first.next }));
    expect([...names(first), ...names(second)].map((n: string) => n.slice(-1))).toEqual(['A', 'B', 'C']);
  });

  it('names the entry a field holds', async () => {
    const via = await ok(t.post(`${T}/fields`, { kind: 'company', name: `Via ${tag}`, type: 'entry' }, ana.auth), 201);
    await ok(t.patch(`${T}/entries/${ids.a}`, { values: { [via.id]: ids.b } }, ben.auth));
    const r = await ok(q([{ crm: { tracked: true } }], { columns: [{ crm: via.id }] }));
    expect(r.results[0].cells[`crm:${via.id}`].items).toEqual([{ value: ids.b, entity: expect.objectContaining({ id: ids.b, name: `Crmq${tag} B` }), source: 'crm' }]);
  });

  it('puts many on a pipeline at once, each one once', async () => {
    const many = await ok(t.post(`${T}/pipelines`, { name: `Many ${tag}`, kind: 'company' }, ana.auth), 201);
    const at = `${T}/pipelines/${many.id}/cards`;
    await ok(t.post(at, { entity: ids.a, stage: many.stages[1].id }, ana.auth), 201);
    expect(await ok(t.post(`${at}/many`, { entities: [ids.a, ids.b, ids.c, ids.c] }, ben.auth), 201)).toEqual({ added: 2, already: 1 });
    const { cards } = await ok(t.get(at, ana.auth));
    expect(cards.map((c: any) => [c.entity.id, c.stage_id, c.owner])).toEqual([[ids.b, many.stages[0].id, ben.id], [ids.c, many.stages[0].id, ben.id], [ids.a, many.stages[1].id, ana.id]]);
    expect((await t.post(`${at}/many`, { entities: [uid('person')] }, ben.auth)).status).toBeGreaterThanOrEqual(400);
    await ok(t.del(`${T}/pipelines/${many.id}`, ana.auth));
  });

  it('tells an outsider nothing', async () => {
    for (const crm of [{ pipeline: pipe.id }, { pipeline: pipe.id, not: true }, { field: score.id, gte: 1 }]) {
      const r = await q([{ crm }], {}, mia);
      expect([r.status, JSON.stringify(r.body).includes(`Q ${tag}`)]).toEqual([400, false]);
    }
    expect(names(await ok(q([{ crm: { tracked: true } }], {}, mia)))).toEqual([]);
    expect((await q([], { columns: [{ crm: score.id }] }, mia)).status).toBe(400);
    expect((await ok(q([], { columns: [{ crm: 'owner' }] }, mia))).results.every((r: any) => Object.keys(r.cells).length === 0)).toBe(true);
  });
});

describe('facts only a space can see', () => {
  const M = '/v0/crm/me';
  const set = (subject: object, predicate: string, value?: unknown, more = {}) => ({ op: 'set', subject, predicate, value, ...more });
  const facts = async (id: string, who?: Auth) => ((await t.get(`/v0/entities/${encodeURIComponent(id)}`, who)).body.facts ?? []) as any[];
  const said = async (id: string, predicate: string, who?: Auth) => (await facts(id, who)).filter((f) => f.predicate === predicate).map((f) => f.value);
  const known = uid('company');

  beforeAll(async () => {
    await t.write('public/test', [nameClaim(known, 'Halyard'), { subject: ref(known), predicate: 'domain', value: `halyard-${tag}.example`, source_ref: 'x' }, { subject: ref(known), predicate: 'headcount', value: 12, source_ref: 'x' }]);
  });

  it('a fact in the Team stands in front of the public one for the Team alone, and is undone as one change', async () => {
    const r = await ok(t.post(`${T}/edits`, { changes: [set({ id: known }, 'headcount', 41)], source: 'https://notes.example/1', note: 'From the call' }, ben.auth));
    expect(r).toMatchObject({ published: true, entities: {} });
    expect(await said(known, 'headcount', ana.auth)).toEqual([41]);
    expect([await said(known, 'headcount', mia.auth), await said(known, 'headcount')]).toEqual([[12], [12]]);
    const history = await ok(t.get(`/v0/entities/${known}/history`, ana.auth));
    expect(history.events.find((e: any) => e.id === r.action)).toMatchObject({ layer: 'firm/crm', note: 'From the call', by: { id: ben.id } });
    await ok(t.post(`/v0/edits/${r.action}/undo`, {}, ana.auth));
    expect(await said(known, 'headcount', ana.auth)).toEqual([12]);
  });

  it('takes back only what the space itself said', async () => {
    await ok(t.post(`${M}/edits`, { changes: [set({ id: known }, 'headcount', 50)] }, mia.auth));
    expect([await said(known, 'headcount', mia.auth), await said(known, 'headcount', ana.auth)]).toEqual([[50], [12]]);
    await ok(t.post(`${M}/edits`, { changes: [{ op: 'remove', subject: { id: known }, predicate: 'headcount', value: 12 }] }, mia.auth));
    expect(await said(known, 'headcount', mia.auth)).toEqual([50]);
    await ok(t.post(`${M}/edits`, { changes: [{ op: 'remove', subject: { id: known }, predicate: 'headcount', value: 50 }] }, mia.auth));
    expect(await said(known, 'headcount', mia.auth)).toEqual([12]);
  });

  it('adds an entry with a private id and a link to it, which nobody else can find', async () => {
    const domain = `osprey-${tag}.example`;
    const { entities } = await ok(
      t.post(
        `${T}/edits`,
        { new: { it: { kind: 'company' } }, changes: [set({ new: 'it' }, 'name', `Osprey ${tag}`), set({ new: 'it' }, 'domain', `https://www.${domain}/`), set({ new: 'it' }, 'invested_in', undefined, { object: { id: known }, valid_from: '2026-11-01' })] },
        ben.auth,
      ),
    );
    expect(entities.it).toMatch(/^local:company:t-/);
    expect(await said(entities.it, 'domain', ana.auth)).toEqual([domain]);
    const investors = async (who?: Auth) => ((await t.get(`/v0/entities/${known}`, who)).body.incoming as any[]).map((f) => f.subject.id);
    expect([await investors(ana.auth), await investors(mia.auth), await investors()]).toEqual([[entities.it], [], []]);
    expect((await t.get(`/v0/entities/${encodeURIComponent(entities.it)}`, mia.auth)).status).toBe(404);
    expect((await ok(t.get(`${T}/entries/${encodeURIComponent(entities.it)}`, ana.auth))).in_space).toBe(true);

    // The same thing again is the entry that is there, for the Team; for a member it is still new.
    const again = { new: { it: { kind: 'company' } }, changes: [set({ new: 'it' }, 'name', 'Osprey'), set({ new: 'it' }, 'domain', domain)] };
    expect(await ok(t.post(`${T}/edits`, again, ana.auth), 409)).toMatchObject({ error: 'exists', entities: { it: { id: entities.it } } });
    expect((await ok(t.post(`${M}/edits`, again, mia.auth))).entities.it).toMatch(/^local:company:u/);
  });

  it('never puts what only one person can see into the Team', async () => {
    const { entities } = await ok(t.post(`${M}/edits`, { new: { it: { kind: 'company' } }, changes: [set({ new: 'it' }, 'name', 'Mine')] }, ben.auth));
    const link = { changes: [set({ id: entities.it }, 'invested_in', undefined, { object: { id: known } })] };
    expect((await t.post(`${T}/edits`, link, ben.auth)).status).toBe(400);
    expect((await t.post('/v0/edits', link, ana.auth)).status).toBe(400);
    expect((await t.post(`${T}/edits`, { changes: [set({ id: known }, 'headcount', 1)] }, mia.auth)).status).toBe(403);
  });

  it('says what is here already, to each caller as far as they can see', async () => {
    const domain = `petrel-${tag}.example`;
    const { entities } = await ok(t.post(`${T}/edits`, { new: { it: { kind: 'company' } }, changes: [set({ new: 'it' }, 'name', `Petrel ${tag}`), set({ new: 'it' }, 'domain', domain)] }, ben.auth));
    const entries = [
      { kind: 'company', name: 'Another name', keys: { domain: [`https://www.${domain}/about`], not_a_field: ['x'] } },
      { kind: 'company', name: `petrel ${tag}` },
      { kind: 'company', name: 'Halyard', keys: { domain: [`halyard-${tag}.example`] } },
      { kind: 'person', name: `Petrel ${tag}` },
    ];
    const seen = async (path: string, who?: Auth) => (await ok(t.post(path, { entries }, who))).entries.map((e: any) => [e.same?.id ?? null, e.named.map((n: any) => n.id)]);
    const none = [null, []];
    expect(await seen(`${T}/match`, ana.auth)).toEqual([[entities.it, []], [null, [entities.it]], [known, []], none]);
    // The public question answers about the public graph, for the Team too.
    for (const who of [ana.auth, mia.auth, undefined]) expect(await seen('/v0/match', who)).toEqual([none, none, [known, []], none]);
    expect(await seen(`${M}/match`, mia.auth)).toEqual([none, none, [known, []], none]);
  });

  it('is offered on the card', async () => {
    const spaces = async (who: Auth) => (await ok(t.get('/v0/server', who))).you.spaces;
    expect([await spaces(ana.auth), await spaces(mia.auth), await spaces({ ...ana.auth, 'x-rebox-see': 'team' })]).toEqual([['team', 'me'], ['me'], ['team']]);
  });
});

describe('more kinds of fields', () => {
  const field = (body: object) => ok(t.post(`${T}/fields`, body, ana.auth), 201);
  const entry = async (kind: string, name: string) => (await ok(t.post(`${T}/entries`, { kind, name: `${name} ${tag}` }, ana.auth), 201)).id as string;
  const patch = (id: string, body: object) => t.patch(`${T}/entries/${id}`, body, ben.auth);

  it('reads an email, a phone number, a percentage and a rating', async () => {
    const id = await entry('company', 'Typed');
    const cases: [string, unknown, unknown, unknown][] = [
      ['email', ' Mailto:Ann@Acme.COM', 'ann@acme.com', 'ann at acme'],
      ['phone', 'tel:+1 (415) 555-0100 ext 12', '+1 (415) 555-0100 ext 12', '12'],
      ['percent', '12.5%', 12.5, 'most'],
      ['rating', '4/5', 4, 6],
      ['rating', '★★★☆☆', 3, '0'],
    ];
    for (const [i, [type, typed, kept, wrong]] of cases.entries()) {
      const f = await field({ kind: 'company', name: `${type} ${i} ${tag}`, type });
      expect((await ok(patch(id, { values: { [f.id]: typed } }))).values[f.id]).toBe(kept);
      expect((await patch(id, { values: { [f.id]: wrong } })).status).toBe(400);
      await ok(t.del(`${T}/fields/${f.id}`, ana.auth));
    }
  });

  it('a field of several entries shows on the other side, and can be changed from there', async () => {
    const f = await field({ kind: 'company', name: `Advisers ${tag}`, type: 'entries', target_kind: 'person', inverse_name: 'Advises' });
    const [acme, bolt, ann, bob] = [await entry('company', 'Acme'), await entry('company', 'Bolt'), await entry('person', 'Ann'), await entry('person', 'Bob')];
    expect((await ok(patch(acme, { values: { [f.id]: [ann, bob, ann] } }))).values[f.id]).toEqual([ann, bob]);
    expect((await patch(acme, { values: { [f.id]: [bolt] } })).body.details[0].message).toMatch(/takes a person/);
    expect((await patch(acme, { values: { [f.id]: ['rbx:person:nobody-here'] } })).status).toBe(400);
    const side = async (id: string) => ((await ok(t.get(`${T}/entries/${id}`, ben.auth))).linked[f.id] ?? []).map((l: any) => [l.entity.id, l.card]);
    expect(await side(ann)).toEqual([[acme, null]]);

    await ok(patch(ann, { linked: { [f.id]: { add: [bolt], remove: [acme] } } }));
    expect(await side(ann)).toEqual([[bolt, null]]);
    expect((await ok(t.get(`${T}/entries/${acme}`, ben.auth))).values[f.id]).toEqual([bob]);
    expect((await patch(ann, { linked: { [f.id]: { add: [bob] } } })).body.details[0].message).toMatch(/is a field of company/);

    const q = await ok(t.post('/v0/query', { find: 'company', where: [{ crm: { field: f.id, in: [bob] } }], columns: [{ crm: f.id }] }, ben.auth));
    expect(q.results.map((r: any) => [r.id, r.cells[`crm:${f.id}`].items.map((i: any) => i.entity.id)])).toEqual([[acme, [bob]]]);
    const csv = (await t.get(`${T}/export.csv?kind=company`, ben.auth)).body as string;
    expect(csv.split('\n').find((l) => l.startsWith(`Bolt ${tag}`))).toContain(`Ann ${tag}`);

    // An entry that is gone is in nobody's field.
    await ok(t.post(`${T}/entries/remove`, { ids: [bob] }, ben.auth));
    expect((await ok(t.get(`${T}/entries/${acme}`, ben.auth))).values[f.id]).toBeUndefined();
    await ok(t.patch(`${T}/fields/${f.id}`, { inverse_name: null }, ana.auth));
    expect(await side(ann)).toEqual([]);
  });

  it("a card's field points at its card, and follows a merge", async () => {
    const f = await field({ pipeline_id: deals.id, name: `Source ${tag}`, type: 'entry', target_kind: 'person', inverse_name: 'Sourced' });
    const acme = await entry('company', 'Carded');
    const made = await ok(t.post(`${T}/entries`, { kind: 'person', keys: { linkedin: `https://www.linkedin.com/in/src${tag}` } }, ana.auth), 201);
    const card = await ok(t.post(`${T}/pipelines/${deals.id}/cards`, { entity: acme, values: { [f.id]: made.id } }, ana.auth), 201);
    const id = uid('person');
    await t.write('public/test', [nameClaim(id, 'Sourcer'), { subject: ref(id), predicate: 'linkedin', value: `https://linkedin.com/in/src${tag}`, source_ref: 'd' }]);
    await t.owner`update crm_space set reconciled_at = null`;
    const panel = await ok(t.get(`${T}/entries/${id}`, ben.auth));
    expect(panel.linked[f.id]).toMatchObject([{ card: card.id, entity: { id: acme } }]);
    await ok(t.post(`${T}/cards/remove`, { ids: [card.id] }, ana.auth));
    expect((await ok(t.get(`${T}/entries/${id}`, ben.auth))).linked).toEqual({});
  });

  it("nobody outside the team learns of a link, and a personal entry does not fit in the team's", async () => {
    const f = await field({ kind: 'company', name: `Scout ${tag}`, type: 'entry', inverse_name: 'Scouted' });
    const [acme, ann] = [await entry('company', 'Hidden'), uid('person')];
    await t.write('public/test', [nameClaim(ann, 'Ann Public')]);
    await ok(patch(acme, { values: { [f.id]: ann } }));
    expect((await ok(t.get(`/v0/crm/me/entries/${ann}`, mia.auth))).linked).toEqual({});
    const mine = await ok(t.post('/v0/crm/me/entries', { kind: 'person', name: `Mine ${tag}` }, ben.auth), 201);
    expect((await patch(acme, { values: { [f.id]: mine.id } })).status).toBe(400);
  });

  it('only entries have another side', async () => {
    expect((await t.post(`${T}/fields`, { kind: 'company', name: 'x', type: 'text', inverse_name: 'y' }, ana.auth)).status).toBe(400);
    expect((await t.post(`${T}/fields`, { kind: 'company', name: 'x', type: 'entry', target_kind: 'nothing' }, ana.auth)).status).toBe(400);
  });

  it('a CSV names the entries of a field', async () => {
    const f = await field({ kind: 'company', name: `Board ${tag}`, type: 'entries', target_kind: 'person', inverse_name: 'On the board of' });
    const [cy, di] = [await entry('person', 'Cy'), await entry('person', 'Di')];
    const spec = { kind: 'company', mapping: [{ to: 'name' }, { to: 'field', field: f.id }] };
    const rows = [[`Boarded ${tag}`, `cy ${tag}; Di ${tag}`], [`Unknown ${tag}`, 'Nobody Known']];
    const seen = await ok(t.post(`${T}/imports/preview`, { ...spec, rows }, ben.auth));
    expect(seen.rows.map((r: any) => r.problems.length)).toEqual([0, 1]);
    const { id } = await ok(t.post(`${T}/imports`, spec, ben.auth), 201);
    expect((await ok(t.post(`${T}/imports/${id}/rows`, { offset: 0, rows }, ben.auth))).problems).toHaveLength(1);
    const linked = (await ok(t.get(`${T}/entries/${cy}`, ben.auth))).linked[f.id];
    expect(linked).toMatchObject([{ entity: { name: `Boarded ${tag}` } }]);
    expect((await ok(t.get(`${T}/entries/${linked[0].entity.id}`, ben.auth))).values[f.id]).toEqual([cy, di]);
  });
});
