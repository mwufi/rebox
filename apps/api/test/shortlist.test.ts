/** Two founders, Ana and Ben, on one shortlist, and what everybody else can find out about it. */
import { beforeAll, describe, expect, it } from 'vitest';
import { localIdPrefix, type GraphRole } from '../src/auth.js';
import { ADMIN, nameClaim, ref, setupApp, uid } from './helpers.js';

const t = setupApp({ env: 'prod' });
/** The same graph, for members only. */
const closed = setupApp({ env: 'prod', config: { access: 'private' } });
const admin = { authorization: `Bearer ${ADMIN}` };
const tag = `sl${process.pid}`;
const T = '/v0/crm/team';
type Auth = Record<string, string>;
type Who = { id: string; auth: Auth };

async function ok<T = any>(r: Promise<{ status: number; body: T }>, status = 200): Promise<T> {
  const { status: got, body } = await r;
  expect([got, body]).toEqual([status, body]);
  return body;
}
async function account(name: string, role: GraphRole): Promise<Who> {
  const id = `${name.toLowerCase()}_${tag}`;
  const { token } = await ok(t.post('/v0/admin/users', { id, name, role }, admin), 201);
  return { id, auth: { authorization: `Bearer ${token}` } };
}

let ana: Who;
let ben: Who;
let mia: Who;
const pebble = uid('company', 'pebble');
const salt = uid('company', 'salt');
const heron = uid('company', 'heron');

beforeAll(async () => {
  ana = await account('Ana', 'steward');
  ben = await account('Ben', 'editor');
  mia = await account('Mia', 'member');
  await t.write('public/test', [nameClaim(pebble, `Pebble ${tag}`), nameClaim(salt, `Salt ${tag}`), nameClaim(heron, `Heron ${tag}`)]);
});

let made = 0;
async function shortlist(entities = [pebble, salt], who = ana) {
  const { pipeline, added } = await ok(t.post(`${T}/shortlists`, { name: `Round ${tag} ${++made}`, kind: 'company', entities }, who.auth), 201);
  expect(added).toBe(entities.length);
  const field = (await ok(t.get(T, who.auth))).fields.find((f: any) => f.pipeline_id === pipeline.id);
  const cards = async (as = who) => (await ok(t.get(`${T}/pipelines/${pipeline.id}/cards`, as.auth))).cards as any[];
  const card = async (entity: string, as = who) => (await cards(as)).find((c) => c.entity.id === entity);
  return { pipeline, note: field.id as string, cards, card, field };
}
const change = (who: Who, card: any, patch: unknown, revision = card.revision) => t.patch(`${T}/cards`, { ids: [card.id], patch, revisions: { [card.id]: revision } }, who.auth);

describe('a shortlist', () => {
  it('is made on purpose by a steward, with stages, a note and each entry once', async () => {
    const { pipeline, field, cards } = await shortlist();
    expect(pipeline).toMatchObject({ layout: 'list', kind: 'company', cards: 2 });
    expect(pipeline.stages.map((s: any) => s.name)).toEqual(['To contact', 'Intro asked', 'Contacted', 'Meeting', 'Committed', 'Passed']);
    expect(field).toMatchObject({ name: 'Team note', type: 'text' });
    expect((await cards()).map((c) => [c.entity.id, c.owner])).toEqual([[pebble, ana.id], [salt, ana.id]]);

    expect((await t.post(`${T}/pipelines/${pipeline.id}/cards`, { entity: salt }, ben.auth)).status).toBe(409);
    // Two people add the same one at the same moment.
    const both = await Promise.all([ana, ben].map((w) => t.post(`${T}/pipelines/${pipeline.id}/cards/many`, { entities: [heron, salt] }, w.auth)));
    expect(both.map((r) => r.body.added).sort()).toEqual([0, 1]);
    expect(await cards()).toHaveLength(3);
  });

  it('leaves nothing behind when it cannot take its entries, and its name is not taken twice', async () => {
    const name = `Whole ${tag}`;
    const make = (entities: string[], who = ana) => t.post(`${T}/shortlists`, { name, kind: 'company', entities }, who.auth);
    expect((await make([pebble, 'rbx:company:nowhere'])).status).toBe(400);
    expect((await ok(t.get(T, ana.auth))).pipelines.map((p: any) => p.name)).not.toContain(name);
    expect((await make([], ben)).status).toBe(403);
    await ok(make([pebble]), 201);
    expect((await make([pebble])).status).toBe(409);
  });

  it('any pipeline can be shown as a list, for everyone at once', async () => {
    const p = await ok(t.post(`${T}/pipelines`, { name: `Board ${tag}`, kind: 'company' }, ana.auth), 201);
    expect(p.layout).toBe('board');
    expect((await t.patch(`${T}/pipelines/${p.id}`, { layout: 'list' }, ben.auth)).status).toBe(403);
    await ok(t.patch(`${T}/pipelines/${p.id}`, { layout: 'list' }, ana.auth));
    expect((await ok(t.get(T, ben.auth))).pipelines.find((x: any) => x.id === p.id).layout).toBe('list');
    expect((await t.patch(`${T}/pipelines/${p.id}`, { layout: 'grid' }, ana.auth)).status).toBe(400);
  });
});

describe('two members', () => {
  it('change different entries, and each sees what the other did', async () => {
    const { pipeline, note, card } = await shortlist();
    const [a, b] = [await card(pebble), await card(salt, ben)];
    await ok(change(ana, a, { owner: ben.id, values: { [note]: 'Warm intro through Mossgate' } }));
    await ok(change(ben, b, { stage: pipeline.stages[2].id }));
    await ok(t.post(`${T}/tasks`, { title: 'Send the deck', due_on: '2027-01-15', assignee: ben.id, entries: [pebble] }, ana.auth), 201);
    expect(await card(pebble, ben)).toMatchObject({ owner: ben.id, values: { [note]: 'Warm intro through Mossgate' }, next_task: { title: 'Send the deck', due_on: '2027-01-15' } });
    expect(await card(salt, ana)).toMatchObject({ stage_id: pipeline.stages[2].id });
  });

  it('are told when the same entry changed first, with what it is now, and nothing is overwritten', async () => {
    const { note, card } = await shortlist();
    const seen = await card(pebble);
    await ok(change(ana, seen, { values: { [note]: 'Ana was here' } }));
    const late = await change(ben, seen, { owner: ben.id, values: { [note]: 'Ben was here' } });
    expect([late.status, late.body.error]).toEqual([409, 'stale']);
    expect(late.body.cards).toEqual([await card(pebble)]);
    expect(late.body.cards[0]).toMatchObject({ owner: ana.id, values: { [note]: 'Ana was here' } });
    await ok(change(ben, late.body.cards[0], { values: { [note]: 'Ben was here' } }));
    expect((await card(pebble)).values[note]).toBe('Ben was here');
  });

  it('at the same moment: one is saved and the other is told', async () => {
    const { note, card } = await shortlist();
    for (let i = 0; i < 5; i++) {
      const seen = await card(salt);
      const results = await Promise.all([ana, ben].map((w) => change(w, seen, { values: { [note]: `${w.id} ${i}` } })));
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      const won = results.find((r) => r.status === 200)!;
      expect((await card(salt)).values[note]).toBe(won.body.cards[0].values[note]);
    }
  });

  it('a revision covers what people set, not where the card stands or a task about it', async () => {
    const { note, card } = await shortlist();
    const was = await card(pebble);
    await ok(t.patch(`${T}/cards`, { ids: [was.id], patch: { before: null } }, ben.auth));
    await ok(t.post(`${T}/tasks`, { title: 'Call', entries: [pebble] }, ben.auth), 201);
    expect((await card(pebble)).revision).toBe(was.revision);
    for (const patch of [{ title: 'Lead' }, { value: 5 }, { owner: null }, { values: { [note]: 'x' } }]) {
      const before = await card(pebble);
      expect((await ok(change(ana, before, patch))).cards[0].revision).not.toBe(before.revision);
    }
    // One stale card stops a change to several.
    const [a, b] = [await card(pebble), await card(salt)];
    expect((await t.patch(`${T}/cards`, { ids: [a.id, b.id], patch: { owner: ben.id }, revisions: { [a.id]: a.revision, [b.id]: 'older' } }, ana.auth)).status).toBe(409);
    expect((await card(pebble)).owner).toBe(null);
  });
});

describe('who can find out', () => {
  it('a member who is taken off the team loses it at once', async () => {
    const cat = await account(`Cat${made}`, 'editor');
    const { pipeline, card } = await shortlist();
    const seen = await card(pebble, cat);
    await ok(t.patch(`/v0/admin/users/${cat.id}`, { role: 'member' }, admin));
    for (const who of [cat, mia, { id: '', auth: {} }]) {
      const refused = who.id ? 403 : 401;
      expect((await t.get(T, who.auth)).status).toBe(refused);
      expect((await t.get(`${T}/pipelines/${pipeline.id}/cards`, who.auth)).status).toBe(refused);
      expect((await t.get(`${T}/export.csv?pipeline=${pipeline.id}`, who.auth)).status).toBe(refused);
      expect((await change(who, seen, { owner: null })).status).toBe(refused);
      expect((await t.post(`${T}/shortlists`, { name: 'x', kind: 'company' }, who.auth)).status).toBe(refused);
    }
    // Nor through their own space.
    expect((await t.get(`/v0/crm/me/pipelines/${pipeline.id}/cards`, cat.auth)).status).toBe(404);
    expect((await t.patch('/v0/crm/me/cards', { ids: [seen.id], patch: { owner: null } }, cat.auth)).status).toBe(404);
  });

  it('a personal entry with the same name and domain stays out of the team’s results', async () => {
    const body = { kind: 'company', name: `Lantern ${tag}`, keys: { domain: `lantern${tag}.com` } };
    const own = await ok(t.post('/v0/crm/me/entries', body, ana.auth), 201);
    await ok(t.post('/v0/crm/me/notes', { body: `Owes me a favour ${tag}`, entries: [own.id] }, ana.auth), 201);
    expect((await t.post(`${T}/shortlists`, { name: `Leak ${tag}`, kind: 'company', entities: [own.id] }, ana.auth)).status).toBe(400);

    const { pipeline, cards } = await shortlist([]);
    expect(await ok(t.post(`${T}/match`, { entries: [{ kind: 'company', name: body.name, keys: { domain: [body.keys.domain] } }] }, ana.auth))).toEqual({ entries: [{ same: null, named: [] }] });
    const team = await ok(t.post(`${T}/entries`, { ...body, name: `Lantern Capital ${tag}` }, ana.auth), 201);
    expect(team).toMatchObject({ created: true });
    expect(team.id).not.toBe(own.id);
    await ok(t.post(`${T}/pipelines/${pipeline.id}/cards`, { entity: team.id }, ana.auth), 201);
    expect((await cards()).map((c) => c.entity.name)).toEqual([`Lantern Capital ${tag}`]);
    const all = JSON.stringify([await cards(), await cards(ben), await ok(t.get(`${T}/entries/${team.id}`, ana.auth)), await ok(t.get(`${T}/activity`, ben.auth))]);
    expect(all).not.toContain(own.id);
    expect(all).not.toContain('Owes me');
  });
});

describe('taking an entry off', () => {
  const off = async (ids: string[], who = ben) => expect(await ok(t.post(`${T}/cards/remove`, { ids }, who.auth))).toEqual({ deleted: ids.length, restorable: true });
  const back = (ids: string[], who = ben) => t.post(`${T}/cards/restore`, { ids }, who.auth);

  it('can be undone, with the note a teammate wrote and everything else on the card', async () => {
    const { pipeline, note, cards, card } = await shortlist([pebble, salt, heron]);
    await ok(change(ben, await card(salt), { stage: pipeline.stages[2].id, owner: ben.id, value: 250_000, title: 'Lead', values: { [note]: 'Do not pitch on Fridays' } }));
    await ok(change(ana, await card(pebble), { values: { [note]: 'Ask Kofi' } }));
    const before = await cards();
    const ids = [(await card(salt)).id, (await card(pebble)).id];
    await off(ids);
    expect((await cards()).map((c) => c.entity.id)).toEqual([heron]);
    expect(await ok(back(ids))).toEqual({ restored: 2, already: 0 });
    expect(await cards()).toEqual(before);
    expect(await ok(back(ids))).toEqual({ restored: 0, already: 2 });

    // The latest removal counts, not the first.
    await ok(change(ana, await card(salt), { values: { [note]: 'Pitch on Monday' } }));
    await off([ids[0]!]);
    await ok(back([ids[0]!], ana));
    expect((await card(salt)).values).toEqual({ [note]: 'Pitch on Monday' });
    const activity = JSON.stringify((await ok(t.get(`${T}/activity?entity=${encodeURIComponent(salt)}`, ben.auth))).events.filter((e: any) => e.verb === 'card_removed'));
    expect(activity).toContain('card_removed');
    expect(activity).not.toContain('Fridays');
  });

  it('leaves an entry that somebody added again, and what was deleted since', async () => {
    const { pipeline, note, cards, card } = await shortlist([pebble, salt]);
    await ok(change(ben, await card(pebble), { values: { [note]: 'Old' } }));
    const field = async (body: object) => ok(t.post(`${T}/fields`, { pipeline_id: pipeline.id, ...body }, ana.auth), 201);
    const gone = await field({ name: `Gone ${tag}`, type: 'text' });
    const pick = await field({ name: `Pick ${tag}`, type: 'multi_select', options: [{ label: 'Warm', color: 'red' }, { label: 'Cold', color: 'blue' }] });
    const who = await field({ name: `Intro ${tag}`, type: 'entry' });
    const friend = await ok(t.post(`${T}/entries`, { kind: 'company', name: `Friend ${tag}` }, ben.auth), 201);
    await ok(change(ben, await card(salt), { stage: pipeline.stages[1].id, values: { [gone.id]: 'x', [pick.id]: ['Warm', 'Cold'], [who.id]: friend.id } }));
    const ids = [(await card(pebble)).id, (await card(salt)).id];
    await off(ids);
    await ok(t.post(`${T}/pipelines/${pipeline.id}/cards`, { entity: pebble, values: { [note]: 'New' } }, ana.auth), 201);
    expect((await t.del(`${T}/fields/${gone.id}`, ana.auth)).status).toBeLessThan(300);
    await ok(t.patch(`${T}/fields/${pick.id}`, { options: pick.options.slice(0, 1) }, ana.auth));
    await ok(t.post(`${T}/entries/remove`, { ids: [friend.id] }, ben.auth));
    await ok(t.patch(`${T}/pipelines/${pipeline.id}`, { stages: pipeline.stages.filter((_: unknown, i: number) => i !== 1) }, ana.auth));

    expect(await ok(back(ids))).toEqual({ restored: 1, already: 1 });
    expect(await cards()).toHaveLength(2);
    expect((await card(pebble)).values).toEqual({ [note]: 'New' });
    expect(await card(salt)).toMatchObject({ id: ids[1], stage_id: pipeline.stages[0].id, values: { [pick.id]: [pick.options[0].id] } });
    expect((await card(salt)).values[who.id]).toBeUndefined();
  });

  it('is undone only by the team, and only for what was taken off', async () => {
    const { card } = await shortlist([pebble]);
    const { id } = await card(pebble);
    expect((await back([id])).status).toBe(404);
    await off([id]);
    expect((await back([id], mia)).status).toBe(403);
    expect((await t.post('/v0/crm/me/cards/restore', { ids: [id] }, ben.auth)).status).toBe(404);
    // An entry taken out of the space goes with everything kept about it.
    await ok(t.post(`${T}/entries/remove`, { ids: [pebble] }, ben.auth));
    expect((await back([id])).status).toBe(404);
  });
});

describe('sharing outside', () => {
  const secret = /Do not pitch|Term sheet|Hidden|Later|stage|owner|value|note|To contact|Passed|task/;
  const list = () => `local:list:${localIdPrefix(ana.id)}${tag}${++made}`;

  it('a reader sees only what was reviewed, whatever happens to the shortlist and the list', async () => {
    const { pipeline, note, card } = await shortlist([pebble, salt]);
    const hidden = await ok(t.post(`${T}/entries`, { kind: 'company', name: `Hidden ${tag}` }, ben.auth), 201);
    await ok(t.post(`${T}/pipelines/${pipeline.id}/cards`, { entity: hidden.id }, ben.auth), 201);
    await ok(change(ben, await card(pebble), { owner: ben.id, value: 250_000, title: 'Term sheet', values: { [note]: 'Do not pitch on Fridays' } }));

    // Ana copies chosen entries to a list of her own, one of them known to the team only.
    const id = list();
    const add = (entity: string) => ({ subject: ref(id), predicate: 'includes', object: ref(entity), value: null, source_ref: id });
    const mine = (claims: unknown[]) => ok(t.post('/v0/me/claims', { layer: `user/${ana.id}/lists`, claims }, ana.auth));
    await mine([{ subject: { mint: { id, kind: 'list' } }, predicate: 'name', value: `Investors ${tag}`, source_ref: id }, add(pebble), add(hidden.id)]);
    const share = (action: string, revision?: string, who = ana, app = t) => app.post('/v0/me/list-share', { list: id, action, ...(revision && { revision }) }, who.auth);
    const preview = await ok(share('preview'));
    const entries = [{ id: pebble, kind: 'company', name: `Pebble ${tag}` }];
    expect(preview).toMatchObject({ title: `Investors ${tag}`, entries });
    expect(JSON.stringify(preview)).not.toContain('Hidden');
    expect((await share('preview', undefined, ben)).status).toBe(404);
    const { token } = await ok(share('share', preview.revision));
    const open = (auth: Auth = {}, app = t) => app.post('/v0/shared-list', { token }, auth);
    const reads = async () => {
      const seen = await ok(open());
      expect(seen).toEqual({ title: `Investors ${tag}`, entries, shared_at: expect.any(String) });
      const { shared_at: _, ...rest } = seen;
      expect(JSON.stringify(rest)).not.toMatch(secret);
    };
    await reads();

    // The working list moves on; the link and Ana's own list do not.
    await ok(change(ben, await card(salt), { stage: pipeline.stages[4].id }));
    await ok(t.post(`${T}/cards/remove`, { ids: [(await card(pebble)).id] }, ben.auth));
    await ok(t.post(`${T}/pipelines/${pipeline.id}/cards/many`, { entities: [heron] }, ben.auth), 201);
    await reads();
    const unchanged = await ok(share('preview'));
    expect(unchanged).toMatchObject({ entries, changed: false });

    // Ana copies one more. The link waits until she has reviewed it.
    await mine([add(salt)]);
    await reads();
    expect((await share('share', unchanged.revision)).status).toBe(409);
    await reads();
    const again = await ok(share('preview'));
    expect(again).toMatchObject({ changed: true });
    await ok(share('share', again.revision));
    expect((await ok(open())).entries.map((e: any) => e.id).sort()).toEqual([pebble, salt].sort());

    // On a graph for members only, the link is not a way in.
    expect((await open({}, closed)).status).toBe(401);
    expect((await open(mia.auth, closed)).status).toBe(200);

    await ok(share('revoke'));
    expect((await open()).status).toBe(404);
    expect((await open(mia.auth, closed)).status).toBe(404);
  });
});
