import { afterEach, describe, expect, it } from 'vitest';
import type { GraphRole } from '../src/auth.js';
import { ADMIN, nameClaim, setupApp, uid } from './helpers.js';

const t = setupApp({ env: 'prod' });
const locked = setupApp({ env: 'prod', config: { access: 'private' } });
const admin = { authorization: `Bearer ${ADMIN}` };
const tag = `${process.pid}`;
const firm = `firm/crm${tag}`;

async function account(id: string, role: GraphRole = 'member', name = id) {
  const r = await t.post('/v0/admin/users', { id, name, role }, admin);
  expect(r.status).toBe(201);
  return { id, auth: { authorization: `Bearer ${r.body.token}` } };
}
let n = 0;
const teamId = (kind: string) => `local:${kind}:t-${tag}-${++n}`;
const fact = (subject: string, predicate: string, value: unknown, source_ref = 'people') => ({ subject: { id: subject }, predicate, value, source_ref });
const named = (id: string, name: string) => ({ subject: { mint: { id, kind: id.split(':')[1]! } }, predicate: 'name', value: name, source_ref: 'people' });
const factOf = async (id: string, predicate: string, headers?: Record<string, string>) =>
  (await t.get(`/v0/entities/${id}`, headers)).body.facts.find((f: any) => f.predicate === predicate);

afterEach(async () => {
  await t.patch('/v0/settings', { access: 'public', writes: 'reviewed', name: null, description: null, licence: null, contact: null }, admin);
});

describe('roles', () => {
  it('say what each account may do', async () => {
    const yes = async (role: GraphRole) => {
      const a = await account(`can_${role}_${tag}`, role);
      const { you } = (await t.get('/v0/server', a.auth)).body;
      expect(you.graph_role).toBe(role);
      return Object.keys(you.can).filter((k) => you.can[k]);
    };
    expect(await yes('member')).toEqual(['suggest']);
    expect(await yes('editor')).toEqual(['suggest', 'publish', 'team']);
    expect(await yes('steward')).toEqual(['suggest', 'publish', 'team', 'review', 'vocabulary']);
    expect(await yes('owner')).toEqual(['suggest', 'publish', 'team', 'review', 'vocabulary', 'manage', 'remove']);
    expect((await t.get('/v0/server')).body.you.can).toEqual({ suggest: false, publish: false, team: false, review: false, vocabulary: false, manage: false, remove: false });
  });

  it('the who-writes switch changes what a member may do, and nobody else', async () => {
    const member = await account(`sw_member_${tag}`);
    const editor = await account(`sw_editor_${tag}`, 'editor');
    const canOf = async (a: { auth: Record<string, string> }) => {
      const { can } = (await t.get('/v0/server', a.auth)).body.you;
      return [can.suggest, can.publish];
    };
    for (const [writes, expected] of [['open', [true, true]], ['reviewed', [true, false]], ['closed', [false, false]]] as const) {
      expect((await t.patch('/v0/settings', { writes }, admin)).body.writes).toBe(writes);
      expect([writes, await canOf(member)]).toEqual([writes, expected]);
      expect([writes, await canOf(editor)]).toEqual([writes, [true, true]]);
    }
  });

  it('a steward merges under their own name', async () => {
    const steward = await account(`merger_${tag}`, 'steward');
    const [a, b] = [uid('company'), uid('company')];
    await t.write('public/test', [nameClaim(a, 'Dup'), nameClaim(b, 'Dup')]);
    expect((await t.post('/v0/admin/merge', { from: a, into: b }, steward.auth)).status).toBe(200);
    const [row] = await t.owner<{ actor: string }[]>`select actor from merge_log where from_id = ${a}`;
    expect(row!.actor).toBe(steward.id);
  });

  it('a changed role counts on the next request', async () => {
    const a = await account(`demoted_${tag}`, 'editor');
    expect((await t.get('/v0/team', a.auth)).status).toBe(200);
    await t.patch(`/v0/admin/users/${a.id}`, { role: 'member' }, admin);
    expect((await t.get('/v0/team', a.auth)).status).toBe(403);
  });

  it('a graph never loses its last owner', async () => {
    const before = (await t.get('/v0/admin/users', admin)).body.filter((u: any) => u.role === 'owner' && u.status === 'active');
    const a = await account(`owner1_${tag}`, 'owner');
    for (const o of before) await t.patch(`/v0/admin/users/${o.id}`, { role: 'member' }, admin);
    expect((await t.patch(`/v0/admin/users/${a.id}`, { role: 'steward' }, a.auth)).status).toBe(409);
    expect((await t.patch(`/v0/admin/users/${a.id}`, { status: 'revoked' }, a.auth)).status).toBe(409);
    const b = await account(`owner2_${tag}`, 'owner');
    expect((await t.patch(`/v0/admin/users/${a.id}`, { role: 'steward' }, a.auth)).status).toBe(200);
    expect((await t.patch(`/v0/admin/users/${b.id}`, { name: 'Still owner' }, b.auth)).body.role).toBe('owner');
  });

  it('nobody takes the id the admin token acts under', async () => {
    expect((await t.post('/v0/admin/users', { id: 'admin' }, admin)).status).toBe(400);
  });
});

describe('settings', () => {
  it('an owner renames the graph and states its licence', async () => {
    const owner = await account(`set_${tag}`, 'owner');
    const steward = await account(`set_s_${tag}`, 'steward');
    expect((await t.get('/v0/settings', steward.auth)).status).toBe(403);
    expect((await t.get('/v0/settings')).status).toBe(401);
    const r = await t.patch('/v0/settings', { name: 'SF startups', licence: 'CC BY 4.0', contact: 'mailto:hi@example.org' }, owner.auth);
    expect(r.body).toMatchObject({ name: 'SF startups', licence: 'CC BY 4.0', access: 'public', access_locked: false, writes: 'reviewed' });
    expect((await t.get('/v0/server')).body).toMatchObject({ name: 'SF startups', licence: 'CC BY 4.0', contact: 'mailto:hi@example.org', writes: 'reviewed' });
    expect((await t.patch('/v0/settings', { name: null }, owner.auth)).body.name).toBe('Rebox');
    expect((await t.patch('/v0/settings', { colour: 'red' }, owner.auth)).status).toBe(400);
    expect((await t.patch('/v0/settings', {}, owner.auth)).status).toBe(400);
  });

  it('members only: a visitor reads nothing at once', async () => {
    const member = await account(`priv_${tag}`);
    expect((await t.get('/v0/stats')).status).toBe(200);
    await t.patch('/v0/settings', { access: 'private' }, admin);
    expect((await t.get('/v0/stats')).status).toBe(401);
    expect((await t.get('/v0/server')).body).toMatchObject({ access: 'private', kinds: [], you: { can_read: false } });
    expect((await t.get('/v0/stats', member.auth)).status).toBe(200);
  });

  it('REBOX_ACCESS=private cannot be opened from the explorer', async () => {
    expect((await locked.patch('/v0/settings', { access: 'public' }, admin)).status).toBe(409);
    expect((await locked.get('/v0/settings', admin)).body).toMatchObject({ access: 'private', access_locked: true });
    expect((await locked.get('/v0/stats')).status).toBe(401);
  });
});

describe('the Team space', () => {
  it('editors share it; members, visitors and the admin token never see it', async () => {
    const ed = await account(`ed_${tag}`, 'editor', 'Ed');
    const flo = await account(`flo_${tag}`, 'steward', 'Flo');
    const mem = await account(`mem_${tag}`);
    const person = uid('person');
    await t.write('public/test', [nameClaim(person, 'Maya Chen'), fact(person, 'description', 'Founder.', 'd')]);
    const deal = teamId('company');
    const since = (await t.get('/v0/stats')).body.last_seq as number;
    const w = await t.post(
      '/v0/me/claims',
      { layer: firm, claims: [named(deal, 'Secret Deal Co'), fact(person, 'description', 'Raising quietly.'), { subject: { id: person }, predicate: 'worked_at', object: { id: deal }, source_ref: 'people' }] },
      ed.auth,
    );
    expect(w.body).toEqual({ written: 3, minted: 1 });

    expect((await t.get(`/v0/entities/${deal}`, flo.auth)).body.name).toBe('Secret Deal Co');
    expect(await factOf(person, 'description', flo.auth)).toMatchObject({ value: 'Raising quietly.', layer: firm, by: { id: ed.id, name: 'Ed' } });
    expect((await t.get('/v0/server', flo.auth)).body.you).toMatchObject({ team_ids: 't-', layers: expect.arrayContaining([firm]) });

    for (const headers of [undefined, mem.auth, admin]) {
      expect((await t.get(`/v0/entities/${deal}`, headers)).status).toBe(404);
      expect(await factOf(person, 'description', headers)).toMatchObject({ value: 'Founder.' });
      expect(await factOf(person, 'worked_at', headers)).toBeUndefined();
      expect((await t.get('/v0/search?q=secret%20deal', headers)).body).toEqual([]);
      const { changes } = (await t.get(`/v0/changes?after=${since}&limit=1000`, headers)).body;
      expect(changes.some((ch: any) => ch.layer_id === firm)).toBe(false);
    }
    for (const headers of [mem.auth, admin]) {
      expect((await t.post('/v0/me/claims', { layer: firm, claims: [named(teamId('company'), 'X')] }, headers)).status).toBe(403);
      expect((await t.post('/v0/me/forget', { layer: firm, claims: [{ subject: deal }] }, headers)).status).toBe(403);
      expect((await t.get('/v0/team', headers)).status).toBe(403);
    }
  });

  it('mints only its own ids and points only at what the whole team sees', async () => {
    const ed = await account(`mints_${tag}`, 'editor');
    for (const id of [uid('company'), 'local:company:mine']) {
      expect((await t.post('/v0/me/claims', { layer: firm, claims: [named(id, 'X')] }, ed.auth)).status).toBe(400);
    }
    const { local_ids } = (await t.get('/v0/server', ed.auth)).body.you;
    const mine = `local:list:${local_ids}private`;
    await t.post('/v0/me/claims', { layer: `user/${ed.id}/lists`, claims: [named(mine, 'My list')] }, ed.auth);
    const r = await t.post('/v0/me/claims', { layer: firm, claims: [fact(mine, 'name', 'Our list')] }, ed.auth);
    expect(r.status).toBe(400);
    expect(r.body.details[0].message).toMatch(/not visible/);
  });

  it('records who changed what, and only the team can read the record', async () => {
    const ed = await account(`rec_${tag}`, 'editor');
    const flo = await account(`rec2_${tag}`, 'editor');
    const co = teamId('company');
    const write = (value: string, who: { auth: Record<string, string> }) => t.post('/v0/me/claims', { layer: firm, claims: [fact(co, 'description', value)] }, who.auth);
    await t.post('/v0/me/claims', { layer: firm, claims: [named(co, 'Recorded Co')] }, ed.auth);
    await write('First.', ed);
    await write('First.', flo);
    await write('Second.', flo);
    await t.post('/v0/me/forget', { layer: firm, claims: [{ subject: co, predicate: 'description' }] }, ed.auth);
    const read = (visible: string[]) =>
      t.db.withView({ visible, writable: [] }, (tx) => tx`select actor, before->>'value' as before, after->>'value' as after from edit where subject = ${co} and predicate = 'description' order by id`);
    expect((await read([firm])).map((r) => ({ ...r }))).toEqual([
      { actor: ed.id, before: null, after: 'First.' },
      { actor: flo.id, before: 'First.', after: 'Second.' },
      { actor: ed.id, before: 'Second.', after: null },
    ]);
    expect(await read(await t.db.publicLayers())).toHaveLength(0);
  });

  it('a bot given a Team layer writes it and reads it back; a personal layer cannot be given away', async () => {
    const steward = await account(`bots_${tag}`, 'steward');
    const layer = `firm/mail${tag}`;
    const make = (l: string) => t.post('/v0/admin/workers', { name: 'mail', owner: 'us', source: 'mail', layers: [l] }, steward.auth);
    expect((await make(`user/${steward.id}/lists`)).status).toBe(400);
    const bot = (await make(layer)).body;
    const auth = { authorization: `Bearer ${bot.token}` };
    const person = uid('person');
    await t.write('public/test', [nameClaim(person, 'Bo')]);
    const claim = { ...fact(person, 'description', 'Emailed twice.'), evidence: [{ url: 'https://mail.example/1' }] };
    expect((await t.post('/internal/claims', { layer, worker: bot.id, claims: [claim] }, auth)).body).toEqual({ written: 1, minted: 0 });
    expect((await factOf(person, 'description', auth)).value).toBe('Emailed twice.');
    expect((await factOf(person, 'description', steward.auth)).value).toBe('Emailed twice.');
    expect(await factOf(person, 'description')).toBeUndefined();
    expect((await t.patch('/v0/admin/workers/people-external-000000', { trust: 0 }, steward.auth)).status).toBe(400);
  });

  it('lists the people who share it', async () => {
    const ed = await account(`roster_${tag}`, 'editor', 'Rosa');
    const mem = await account(`roster_m_${tag}`);
    const gone = await account(`roster_g_${tag}`, 'editor');
    await t.patch(`/v0/admin/users/${gone.id}`, { status: 'revoked' }, admin);
    const ids = (await t.get('/v0/team', ed.auth)).body;
    expect(ids).toContainEqual({ id: ed.id, name: 'Rosa', avatar: null, role: 'editor' });
    expect(ids.map((a: any) => a.id)).not.toContain(mem.id);
    expect(ids.map((a: any) => a.id)).not.toContain(gone.id);
  });
});
