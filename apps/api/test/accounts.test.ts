import { describe, expect, it } from 'vitest';
import { localIdPrefix } from '../src/auth.js';
import { MEMBER_LIMITS } from '../src/writer.js';
import { ADMIN, INGEST, nameClaim, setupApp, uid } from './helpers.js';

const t = setupApp({ env: 'prod' });
const closed = setupApp({ env: 'prod', config: { access: 'private' } });
const admin = { authorization: `Bearer ${ADMIN}` };
const tag = `${process.pid}`;

async function account(id: string, name?: string) {
  const r = await t.post('/v0/admin/users', name ? { id, name } : { id }, admin);
  expect(r.status).toBe(201);
  return { id, token: r.body.token as string, auth: { authorization: `Bearer ${r.body.token}` }, prefix: localIdPrefix(id) };
}

const listId = (who: { prefix: string }, slug: string) => `local:list:${who.prefix}${slug}`;
const newList = (id: string, name: string) => ({ subject: { mint: { id, kind: 'list' } }, predicate: 'name', value: name, source_ref: id });
const includes = (list: string, target: string, note?: string) => ({
  subject: { id: list },
  predicate: 'includes',
  object: { id: target },
  value: note ? { note } : null,
  source_ref: list,
});

describe('accounts (admin)', () => {
  it('needs an owner or the admin token', async () => {
    expect((await t.post('/v0/admin/users', { id: 'nobody' })).status).toBe(401);
    expect((await t.post('/v0/admin/users', { id: 'nobody' }, { authorization: `Bearer ${INGEST}` })).status).toBe(403);
    expect((await t.get('/v0/admin/users')).status).toBe(401);
  });

  it('creates an account once and shows its token once', async () => {
    const id = `ada_${tag}`;
    const r = await t.post('/v0/admin/users', { id, name: 'Ada' }, admin);
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ id, name: 'Ada', status: 'active', last_seen_at: null });
    expect(r.body.token).toMatch(new RegExp(`^rbxu_${id}_[0-9a-f]{32}$`));
    expect((await t.post('/v0/admin/users', { id }, admin)).status).toBe(409);
    expect((await t.post('/v0/admin/users', { id: 'Not Valid' }, admin)).status).toBe(400);
    const listed = (await t.get('/v0/admin/users', admin)).body.find((a: any) => a.id === id);
    expect(listed).toMatchObject({ id, name: 'Ada', status: 'active' });
    expect(listed.token).toBeUndefined();
    const [row] = await t.owner<{ token_hash: string }[]>`select token_hash from account where id = ${id}`;
    expect(row!.token_hash).not.toContain(r.body.token);
  });

  it('a new token replaces the old one, and revoking an account ends its token for good', async () => {
    const a = await account(`rot_${tag}`);
    expect((await t.get('/v0/server', a.auth)).status).toBe(200);
    const next = (await t.post(`/v0/admin/users/${a.id}/token`, {}, admin)).body.token as string;
    expect((await t.get('/v0/server', a.auth)).status).toBe(401);
    expect((await t.get('/v0/server', { authorization: `Bearer ${next}` })).status).toBe(200);
    expect((await t.patch(`/v0/admin/users/${a.id}`, { status: 'revoked' }, admin)).body.status).toBe('revoked');
    expect((await t.get('/v0/server', { authorization: `Bearer ${next}` })).status).toBe(401);
    expect((await t.patch(`/v0/admin/users/${a.id}`, { status: 'active', name: 'Rot' }, admin)).body).toMatchObject({ status: 'active', name: 'Rot' });
    expect((await t.get('/v0/server', { authorization: `Bearer ${next}` })).status).toBe(401);
    expect((await t.patch(`/v0/admin/users/missing_${tag}`, { name: 'x' }, admin)).status).toBe(404);
    expect((await t.post(`/v0/admin/users/missing_${tag}/token`, {}, admin)).status).toBe(404);
  });
});

describe('reviewing who can get in', () => {
  it('shows how each account gets in, and ends a token nobody needs', async () => {
    const a = await account(`rev_${tag}`, '=Rev, "R"');
    const row = async () => (await t.get('/v0/admin/users', admin)).body.find((x: any) => x.id === a.id);
    expect(await row()).toMatchObject({ has_token: true, token_used_at: null, last_seen_at: null, sessions: 0 });
    await t.get('/v0/server', a.auth);
    const used = await row();
    expect(Date.now() - Date.parse(used.token_used_at)).toBeLessThan(60_000);
    expect(used.last_seen_at).toBe(used.token_used_at);
    const link = (await t.post(`/v0/admin/users/${a.id}/sign-in-link`, {}, admin)).body.link as string;
    const browser = (await t.post('/v0/auth/join', { code: link.split('#')[1] })).body.token as string;
    const token = (await t.post(`/v0/admin/users/${a.id}/token`, {}, a.auth)).status;
    expect(token).toBe(401);
    expect(await row()).toMatchObject({ has_token: false, sessions: 1 });

    const b = await account(`rev2_${tag}`);
    expect((await t.del(`/v0/admin/users/${b.id}/token`, { authorization: `Bearer ${browser}` })).status).toBe(403);
    expect((await t.del(`/v0/admin/users/${b.id}/token`, admin)).body).toEqual({ id: b.id, has_token: false });
    expect((await t.get('/v0/me', b.auth)).status).toBe(401);
    expect((await t.del(`/v0/admin/users/${b.id}/token`, admin)).status).toBe(404);

    const file = await t.get('/v0/admin/users.csv', admin);
    expect(file.headers.get('content-type')).toContain('text/csv');
    const line = (file.body as string).split('\r\n').find((l) => l.startsWith(`${a.id},`))!;
    expect(line).toContain(`${a.id},"'=Rev, ""R""",member,active,link,,1,no,,`);
  });
});

describe('signing in', () => {
  it('the server card says who you are and which layers are yours', async () => {
    const a = await account(`card_${tag}`, 'Card');
    const before = (await t.get('/v0/server', a.auth)).body.you;
    expect(before).toEqual({
      role: 'user',
      can_read: true,
      can: { suggest: true, publish: false, team: false, review: false, vocabulary: false, manage: false, remove: false },
      id: a.id,
      name: 'Card',
      avatar: null,
      graph_role: 'member',
      layers: [],
      local_ids: a.prefix,
      spaces: ['me'],
    });
    await t.post('/v0/me/claims', { layer: `user/${a.id}/lists`, claims: [newList(listId(a, 'one'), 'One')] }, a.auth);
    expect((await t.get('/v0/server', a.auth)).body.you.layers).toEqual([`user/${a.id}/lists`]);
  });

  it('a token for an unknown account, or a wrong secret, is a 401', async () => {
    const a = await account(`bad_${tag}`);
    expect((await t.get('/v0/stats', { authorization: `Bearer rbxu_ghost_${'0'.repeat(32)}` })).status).toBe(401);
    expect((await t.get('/v0/stats', { authorization: `Bearer ${a.token.slice(0, -1)}${a.token.endsWith('0') ? '1' : '0'}` })).status).toBe(401);
  });

  it('an account reads a private server', async () => {
    const r = await closed.post('/v0/admin/users', { id: `in_${tag}` }, admin);
    const auth = { authorization: `Bearer ${r.body.token}` };
    expect((await closed.get('/v0/stats')).status).toBe(401);
    expect((await closed.get('/v0/stats', auth)).status).toBe(200);
  });

  it('an account is not an admin, an ingester or a worker', async () => {
    const a = await account(`plain_${tag}`);
    expect((await t.get('/v0/review', a.auth)).status).toBe(403);
    expect((await t.post('/v0/admin/users', { id: `x_${tag}` }, a.auth)).status).toBe(403);
    expect((await t.post('/internal/claims', { layer: 'public/test', worker: 'test-connector-000001', claims: [] }, a.auth)).status).toBe(403);
    expect((await t.post('/v0/me/claims', { layer: `user/${a.id}/lists`, claims: [] })).status).toBe(401);
    expect((await t.post('/v0/me/claims', { layer: `user/${a.id}/lists`, claims: [] }, admin)).status).toBe(403);
  });
});

describe('personal layers', () => {
  it('a list is private to its owner and shows on the things it includes', async () => {
    const zen = await account(`zen_${tag}`, 'Zen');
    const kit = await account(`kit_${tag}`, 'Kit');
    const person = uid('person');
    await t.write('public/test', [nameClaim(person, 'Maya Chen')]);
    const list = listId(zen, 'favourites');
    const since = (await t.get('/v0/stats')).body.last_seq as number;
    const w = await t.post(
      '/v0/me/claims',
      { layer: `user/${zen.id}/lists`, claims: [newList(list, 'Favourite people'), includes(list, person, 'met at a dinner')] },
      zen.auth,
    );
    expect(w.status).toBe(200);
    expect(w.body).toEqual({ written: 2, minted: 1 });

    const written = ((await t.get(`/v0/changes?after=${since}`, zen.auth)).body.changes as any[]).filter((c) => c.layer_id === `user/${zen.id}/lists`).map((c) => c.seq);
    expect(written.length).toBeGreaterThan(0);
    expect((await t.get('/v0/stats', zen.auth)).body.last_seq).toBeGreaterThanOrEqual(Math.max(...written));
    for (const other of [undefined, kit.auth]) expect(written).not.toContain((await t.get('/v0/stats', other)).body.last_seq);

    const mine = (await t.get(`/v0/entities/${list}`, zen.auth)).body;
    expect(mine).toMatchObject({ kind: 'list', name: 'Favourite people' });
    const edge = mine.facts.find((f: any) => f.predicate === 'includes');
    expect(edge).toMatchObject({ object: { id: person, name: 'Maya Chen' }, value: { note: 'met at a dinner' }, layer: `user/${zen.id}/lists`, worker: null });

    const onPerson = (await t.get(`/v0/entities/${person}`, zen.auth)).body;
    expect(onPerson.incoming.map((f: any) => [f.predicate, f.subject.name])).toEqual([['includes', 'Favourite people']]);
    const found = (await t.post('/v0/query', { find: 'list', where: [] }, zen.auth)).body.results;
    expect(found.map((r: any) => r.id)).toEqual([list]);
    expect((await t.get('/v0/search?q=favourite%20people', zen.auth)).body.map((h: any) => h.id)).toContain(list);
    const inList = { find: 'person', where: [{ edge: { predicate: 'includes', dir: 'in', to: list } }] };
    expect((await t.post('/v0/query', inList, zen.auth)).body.results.map((r: any) => r.id)).toEqual([person]);
    const changes = (await t.get(`/v0/changes?after=${since}&limit=1000`, zen.auth)).body.changes;
    expect(changes.some((ch: any) => ch.layer_id === `user/${zen.id}/lists`)).toBe(true);

    for (const headers of [undefined, kit.auth, admin]) {
      expect((await t.get(`/v0/entities/${list}`, headers)).status).toBe(404);
      expect((await t.get(`/v0/entities/${person}`, headers)).body.incoming).toEqual([]);
      expect((await t.post('/v0/query', { find: 'list', where: [] }, headers)).body.results).toEqual([]);
      expect((await t.post('/v0/query', inList, headers)).body.results ?? []).toEqual([]);
      expect((await t.get('/v0/search?q=favourite%20people', headers)).body).toEqual([]);
      const seen = (await t.get(`/v0/changes?after=${since}&limit=1000`, headers)).body.changes;
      expect(seen.some((ch: any) => ch.layer_id === `user/${zen.id}/lists`)).toBe(false);
      expect((await t.get('/v0/stats', headers)).body.layers.some((l: any) => l.id.startsWith('user/'))).toBe(false);
    }
  });

  it('holds things that live on another server', async () => {
    const a = await account(`far_${tag}`);
    const list = listId(a, 'books');
    const remote = { server: 'https://books.example', id: 'rbx:book:abc', kind: 'book', name: 'The Long Orbit' };
    const w = await t.post(
      '/v0/me/claims',
      { layer: `user/${a.id}/lists`, claims: [newList(list, 'Books'), { subject: { id: list }, predicate: 'includes_remote', value: remote, source_ref: `${remote.server}|${remote.id}` }] },
      a.auth,
    );
    expect(w.status).toBe(200);
    const view = (await t.get(`/v0/entities/${list}`, a.auth)).body;
    expect(view.facts.find((f: any) => f.predicate === 'includes_remote').value).toEqual(remote);
  });

  it('keeps the graphs a person follows, readable in one query and by nobody else', async () => {
    const a = await account(`graphs_${tag}`);
    const graph = listId(a, 'reading').replace('local:list:', 'local:graph:');
    const claim = (predicate: string, value: string) => ({ subject: { mint: { id: graph, kind: 'graph' } }, predicate, value, source_ref: graph });
    const layer = `user/${a.id}/graphs`;
    const w = await t.post('/v0/me/claims', { layer, claims: [claim('graph_address', 'https://books.example'), claim('graph_id', 'rbxs_0123456789abcdef0123'), claim('graph_name', 'Reading Room')] }, a.auth);
    expect([w.status, w.body]).toEqual([200, { written: 3, minted: 1 }]);
    expect((await t.post('/v0/me/claims', { layer, claims: [claim('graph_address', 'https://new.books.example')] }, a.auth)).body).toEqual({ written: 1, minted: 0 });

    const columns = [{ predicate: 'graph_address' }, { predicate: 'graph_id' }, { predicate: 'graph_name' }];
    const mine = (await t.post('/v0/query', { find: 'graph', where: [], columns }, a.auth)).body.results;
    expect(mine.map((r: any) => [r.id, r.cells.graph_address.items[0].value, r.cells.graph_id.items[0].value, r.cells.graph_name.items[0].value])).toEqual([
      [graph, 'https://new.books.example', 'rbxs_0123456789abcdef0123', 'Reading Room'],
    ]);
    for (const headers of [undefined, admin]) expect((await t.post('/v0/query', { find: 'graph', where: [], columns }, headers)).body.results).toEqual([]);
    expect((await t.post('/v0/claims', { layer: 'public/test', worker: 'test', claims: [{ ...claim('graph_address', 'https://x.example'), subject: { mint: { id: `rbx:graph:${tag}`, kind: 'graph' } } }] }, { authorization: `Bearer ${INGEST}` })).status).toBeGreaterThanOrEqual(400);

    expect((await t.post('/v0/me/forget', { layer, claims: [{ subject: graph }] }, a.auth)).body).toEqual({ deleted: 3, entities: 1 });
    expect((await t.get('/v0/server')).body.kinds).toContain('graph');
  });

  it('keeps saved tables for one person, or for the Team, and nobody else', async () => {
    const made = (await t.post('/v0/admin/users', { id: `views_${tag}`, role: 'editor' }, admin)).body;
    const a = { id: made.id, auth: { authorization: `Bearer ${made.token}` } };
    const b = await account(`member_${tag}`);
    const you = (await t.get('/v0/server', a.auth)).body.you;
    const view = (id: string, name: string) =>
      [['view_name', name], ['view_kind', 'company'], ['view_params', 's=name~asc']].map(([predicate, value]) => ({ subject: { mint: { id, kind: 'view' } }, predicate, value, source_ref: id }));
    const [mine, team] = [`local:view:${you.local_ids}m`, `local:view:${you.team_ids}${tag}`];
    expect((await t.post('/v0/me/claims', { layer: `user/${a.id}/views`, claims: view(mine, 'Mine') }, a.auth)).body).toEqual({ written: 3, minted: 1 });
    expect((await t.post('/v0/me/claims', { layer: 'firm/views', claims: view(team, 'Ours') }, a.auth)).body).toEqual({ written: 3, minted: 1 });

    const query = { find: 'view', where: [], columns: [{ predicate: 'view_name' }, { predicate: 'view_params' }] };
    const read = async (headers?: Record<string, string>) =>
      (await t.post('/v0/query', query, headers)).body.results.map((r: any) => [r.id, r.cells.view_name.items[0].value, r.cells.view_params.items[0].value]);
    expect((await read(a.auth)).sort()).toEqual([[mine, 'Mine', 's=name~asc'], [team, 'Ours', 's=name~asc']].sort());
    for (const headers of [undefined, b.auth, admin]) expect(await read(headers)).toEqual([]);
    expect((await t.post('/v0/me/forget', { layer: 'firm/views', claims: [{ subject: team }] }, a.auth)).body).toEqual({ deleted: 3, entities: 1 });
  });

  it('writes only its own layers', async () => {
    const a = await account(`own_${tag}`);
    const b = await account(`other_${tag}`);
    const claim = newList(listId(a, 'l'), 'L');
    for (const layer of [`user/${b.id}/lists`, 'public/test', 'firm/crm', `team/${a.id}/lists`]) {
      const r = await t.post('/v0/me/claims', { layer, claims: [claim] }, a.auth);
      expect([layer, r.status]).toEqual([layer, 403]);
    }
    const withWorker = await t.post('/v0/me/claims', { layer: `user/${a.id}/lists`, worker: 'test-connector-000001', claims: [claim] }, a.auth);
    expect(withWorker.status).toBe(400);
  });

  it('a member has room for so much; an editor is not counted', async () => {
    const was = { ...MEMBER_LIMITS };
    const a = await account(`room_${tag}`);
    const write = (slug: string, layer = 'lists') => t.post('/v0/me/claims', { layer: `user/${a.id}/${layer}`, claims: [newList(listId(a, slug), slug)] }, a.auth);
    try {
      Object.assign(MEMBER_LIMITS, { layers: 2, claims: 2 });
      expect([(await write('a')).status, (await write('b', 'notes')).status]).toEqual([200, 200]);
      const full = await write('c');
      expect(full).toMatchObject({ status: 409, body: { message: 'a member may keep 2 facts of their own; forget some first' } });
      expect((await t.get(`/v0/entities/${listId(a, 'c')}`, a.auth)).status).toBe(404);
      MEMBER_LIMITS.claims = 9;
      expect((await write('d', 'third')).status).toBe(409);
      await t.patch(`/v0/admin/users/${a.id}`, { role: 'editor' }, admin);
      expect((await write('d', 'third')).status).toBe(200);
    } finally {
      Object.assign(MEMBER_LIMITS, was);
    }
  });

  it('two accounts never share a private id prefix', async () => {
    const [{ same }] = (await t.owner`select rebox_local_ids(${`mint_${tag}`}) = ${localIdPrefix(`mint_${tag}`).slice(1, 11)} as same`) as unknown as [{ same: boolean }];
    expect(same).toBe(true);
    const [index] = await t.owner`select indexdef from pg_indexes where indexname = 'account_local_ids_uq'`;
    expect(index!.indexdef).toMatch(/UNIQUE.*rebox_local_ids/);
  });

  it('mints only local ids under its own prefix, so it can never take a public id or another account\'s', async () => {
    const a = await account(`mint_${tag}`);
    const b = await account(`mint2_${tag}`);
    const layer = `user/${a.id}/lists`;
    const publicId = uid('company');
    for (const id of [publicId.replace('rbx:company:', 'rbx:list:'), 'local:list:favourites', listId(b, 'theirs')]) {
      const r = await t.post('/v0/me/claims', { layer, claims: [newList(id, 'X')] }, a.auth);
      expect([id, r.status]).toEqual([id, 400]);
      expect(r.body.details[0].message).toBe(`ids you mint must look like local:list:${a.prefix}<id>`);
    }
    expect((await t.write('public/test', [nameClaim(publicId, 'Public Co')])).status).toBe(200);
    expect((await t.get(`/v0/entities/${publicId}`)).body.name).toBe('Public Co');
  });

  it('a private fact about a public entity wins for its owner only', async () => {
    const a = await account(`note_${tag}`);
    const company = uid('company');
    await t.write('public/test', [nameClaim(company, 'Quillwork'), { subject: { id: company }, predicate: 'description', value: 'Makes pens.', source_ref: 'd' }]);
    const w = await t.post(
      '/v0/me/claims',
      { layer: `user/${a.id}/notes`, claims: [{ subject: { id: company }, predicate: 'description', value: 'Ask about the seed round.', source_ref: 'note' }] },
      a.auth,
    );
    expect(w.status).toBe(200);
    const describe = async (headers?: Record<string, string>) =>
      (await t.get(`/v0/entities/${company}`, headers)).body.facts.find((f: any) => f.predicate === 'description').value;
    expect(await describe(a.auth)).toBe('Ask about the seed round.');
    expect(await describe()).toBe('Makes pens.');
  });

  it('sending the same claims again changes nothing', async () => {
    const a = await account(`same_${tag}`);
    const body = { layer: `user/${a.id}/lists`, claims: [newList(listId(a, 'again'), 'Again')] };
    expect((await t.post('/v0/me/claims', body, a.auth)).body).toEqual({ written: 1, minted: 1 });
    expect((await t.post('/v0/me/claims', body, a.auth)).body).toEqual({ written: 0, minted: 0 });
  });

  it('forgets one item, then a whole list and its entity', async () => {
    const a = await account(`forget_${tag}`);
    const b = await account(`forget2_${tag}`);
    const layer = `user/${a.id}/lists`;
    const [p1, p2] = [uid('person'), uid('person')];
    await t.write('public/test', [nameClaim(p1, 'One'), nameClaim(p2, 'Two')]);
    const list = listId(a, 'gone');
    await t.post('/v0/me/claims', { layer, claims: [newList(list, 'Gone'), includes(list, p1), includes(list, p2)] }, a.auth);

    expect((await t.post('/v0/me/forget', { layer, claims: [{ subject: list, predicate: 'includes', object: p1 }] }, b.auth)).status).toBe(403);
    expect((await t.post('/v0/me/forget', { layer, claims: [{ subject: list, predicate: 'includes', object: p1 }] })).status).toBe(401);
    const one = await t.post('/v0/me/forget', { layer, claims: [{ subject: list, predicate: 'includes', object: p1 }] }, a.auth);
    expect(one.body).toEqual({ deleted: 1, entities: 0 });
    const left = (await t.get(`/v0/entities/${list}`, a.auth)).body.facts.filter((f: any) => f.predicate === 'includes');
    expect(left.map((f: any) => f.object.id)).toEqual([p2]);

    const all = await t.post('/v0/me/forget', { layer, claims: [{ subject: list }] }, a.auth);
    expect(all.body).toEqual({ deleted: 2, entities: 1 });
    expect((await t.get(`/v0/entities/${list}`, a.auth)).status).toBe(404);
    expect((await t.post('/v0/query', { find: 'list', where: [] }, a.auth)).body.results).toEqual([]);
    expect((await t.get(`/v0/entities/${p2}`)).body.name).toBe('Two');
  });

  it('forget never removes a public entity or another layer\'s claims', async () => {
    const a = await account(`keep_${tag}`);
    const company = uid('company');
    await t.write('public/test', [nameClaim(company, 'Stays Co')]);
    const layer = `user/${a.id}/notes`;
    await t.post('/v0/me/claims', { layer, claims: [{ subject: { id: company }, predicate: 'description', value: 'mine', source_ref: 'n' }] }, a.auth);
    expect((await t.post('/v0/me/forget', { layer, claims: [{ subject: company }] }, a.auth)).body).toEqual({ deleted: 1, entities: 0 });
    expect((await t.get(`/v0/entities/${company}`)).body.name).toBe('Stays Co');
    expect((await t.post('/v0/me/forget', { layer: 'public/test', claims: [{ subject: company }] }, a.auth)).status).toBe(403);
  });
});

describe('share a reviewed list', () => {
  it('only discloses the selected title and public entries, and a revoked token stays dead', async () => {
    const owner = await account(`giver_${tag}`);
    const outsider = await account(`otherreader_${tag}`);
    const list = listId(owner, 'firms'), a = uid('company'), b = uid('company');
    const layer = `user/${owner.id}/lists`;
    const local = `local:company:${owner.prefix}small`;
    await t.write('public/sharing', [nameClaim(a, 'North Capital'), nameClaim(b, 'Firth')]);
    const r = await t.post('/v0/me/claims', { layer, claims: [
      newList(list, 'Pre-seed funds'), includes(list, a, 'confidential term sheet'),
      { subject: { id: a }, predicate: 'name', value: 'Secret name', source_ref: 'alias' },
      { subject: { mint: { id: local, kind: 'company' } }, predicate: 'name', value: 'Stealth', source_ref: 'local' },
      includes(list, local),
      { subject: { id: list }, predicate: 'includes_remote', value: { server: 'https://example.com', id: b, name: 'From elsewhere', kind: 'company' }, source_ref: 'away' },
    ] }, owner.auth);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const call = (action: string, revision?: string, auth: Record<string,string> = owner.auth) =>
      t.post('/v0/me/list-share', { list, action, revision }, auth);
    const open = (token: string, auth?: Record<string,string>) => t.post('/v0/shared-list', { token }, auth);
    expect((await call('preview', undefined, outsider.auth)).status).toBe(404);
    expect((await call('preview', undefined, { ...owner.auth, 'x-rebox-see': 'team' })).status).toBe(403);
    const preview = await call('preview');
    expect(preview.status, JSON.stringify(t.logs.slice(-2))).toBe(200);
    const entries = [{ id: a, name: 'North Capital', kind: 'company' }];
    expect(preview.body).toMatchObject({ title: 'Pre-seed funds', entries, omitted: 2, token: null });
    expect((await call('share')).status).toBe(409);
    const posted = await call('share', preview.body.revision);
    expect(posted.status, JSON.stringify(t.logs.slice(-2))).toBe(200);
    const token = posted.body.token;
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect((await open(token)).body).toEqual({ title: 'Pre-seed funds', entries, shared_at: expect.any(String) });
    expect((await open(token, owner.auth)).body.entries).toEqual(entries);
    expect(JSON.stringify(t.logs)).not.toContain(token);
    expect((await t.owner`select verifier from list_share where list_id = ${list}`)[0]!.verifier).not.toBe(token);
    const current = (await call('preview')).body;
    expect(current.token).toBe(token);
    await t.post('/v0/me/claims', { layer, claims: [includes(list, b)] }, owner.auth);
    expect((await open(token)).body.entries).toEqual(entries);
    expect((await call('share', current.revision)).status).toBe(409);
    const fresh = (await call('preview')).body;
    expect(fresh.changed).toBe(true);
    expect((await call('share', fresh.revision)).body.token).toBe(token);
    expect((await open(token)).body.entries).toHaveLength(2);
    await call('revoke');
    expect((await open(token)).status).toBe(404);
    const again = (await call('share', (await call('preview')).body.revision)).body.token;
    expect(again).not.toBe(token);
    expect((await open(token)).status).toBe(404);
    expect((await open(again)).status).toBe(200);
    await t.post('/v0/me/forget', { layer, claims: [{ subject: list }] }, owner.auth);
    expect((await open(again)).status).toBe(404);
  });
  it('members-only graphs still require sign-in', async () => {
    expect((await closed.post('/v0/shared-list', { token: 'a'.repeat(64) })).status).toBe(401);
  });
});
