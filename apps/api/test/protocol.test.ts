/** docs/PROTOCOL.md: app keys, the vocabulary, sync and the live stream. */
import { beforeAll, describe, expect, it } from 'vitest';
import { createLive } from '../src/live.js';
import { createTestDb, DB_NAME } from './global-setup.js';
import { ADMIN, nameClaim, setupApp, uid } from './helpers.js';

const urls = createTestDb(`${DB_NAME}_protocol`);
const t = setupApp({ urls, env: 'prod' });
const admin = { authorization: `Bearer ${ADMIN}` };
type Head = Record<string, string>;
const people = {} as Record<'zen' | 'ana' | 'mem', Head>;

const vocabulary = {
  kinds: [
    { id: 'session', one: 'Session', many: 'Sessions' },
    { id: 'project', one: 'Project', many: 'Projects' },
  ],
  predicates: [
    { id: 'session_started_at', subject_kinds: ['session'], cardinality: 'one', meta: { label: 'Started', value_type: 'date' } },
    { id: 'session_file', subject_kinds: ['session'], cardinality: 'many', meta: { label: 'File' } },
    { id: 'worked_on', subject_kinds: ['session'], object_kind: 'project', cardinality: 'many', meta: { label: 'Worked on', inverse: 'Sessions' } },
  ],
};
const project = (key: string, name = key) => ({ kind: 'project', key, fields: { name } });
const session = (key: string, projects: string[] = [], fields: object = {}) => ({
  kind: 'session', key, fields: { name: key, ...fields }, links: { worked_on: projects.map((k) => ({ kind: 'project', key: k })) },
});
const sync = (who: Head, visibility: string, entries: unknown[], more: object = {}) => t.post('/v0/sync', { source: 'sessions', visibility, entries, ...more }, who);
const factsOf = async (who: Head, id: string) => {
  const r = await t.get(`/v0/entities/${id}`, who);
  return r.status === 200 ? r.body : null;
};
const values = (view: any, predicate: string) => view.facts.filter((f: any) => f.predicate === predicate).map((f: any) => f.object?.id ?? f.value);
const key = async (who: Head, body: object): Promise<Head> => {
  const r = await t.post('/v0/me/apps', body, who);
  expect(r.status).toBe(201);
  return { authorization: `Bearer ${r.body.key}` };
};

beforeAll(async () => {
  for (const [id, role] of [['zen', 'owner'], ['ana', 'editor'], ['mem', 'member']] as const) {
    const r = await t.post('/v0/admin/users', { id, name: id, role }, admin);
    people[id] = { authorization: `Bearer ${r.body.token}` };
  }
});

describe('the vocabulary', () => {
  it('is refused to those who may not add to it, saying what is missing', async () => {
    const r = await t.post('/v0/vocabulary', vocabulary, people.ana);
    expect(r.status).toBe(403);
    expect(r.body.missing).toEqual({ kinds: ['session', 'project'], predicates: ['session_started_at', 'session_file', 'worked_on'] });
  });

  it('adds once, and is then fine for anyone', async () => {
    expect((await t.post('/v0/vocabulary', vocabulary, people.zen)).body.added.kinds).toEqual(['session', 'project']);
    for (const who of [people.zen, people.ana, people.mem]) {
      expect(await t.post('/v0/vocabulary', vocabulary, who)).toMatchObject({ status: 200, body: { added: { kinds: [], predicates: [] } } });
    }
    expect((await t.get('/v0/server')).body.kind_names.session).toEqual({ one: 'Session', many: 'Sessions' });
  });

  it('leaves what is there as it is', async () => {
    const other = { ...vocabulary.predicates[2]!, meta: { label: 'Renamed' } };
    await t.post('/v0/vocabulary', { ...vocabulary, predicates: [other] }, people.zen);
    expect((await t.get('/v0/predicates')).body.find((p: any) => p.id === 'worked_on').meta.label).toBe('Worked on');
    const field = await t.post('/v0/vocabulary', { predicates: [{ id: 'worked_on', subject_kinds: ['session'], cardinality: 'many' }] }, people.zen);
    expect([field.status, field.body.message]).toEqual([409, expect.stringContaining('worked_on is a link here')]);
    const lost = await t.post('/v0/vocabulary', { predicates: [{ id: 'x', subject_kinds: ['spaceship'], cardinality: 'one' }] }, people.zen);
    expect(lost.body.details[0].message).toContain('list the kind spaceship');
  });

  it('widens a field to another kind', async () => {
    const r = await t.post('/v0/vocabulary', { predicates: [{ id: 'session_file', subject_kinds: ['project'], cardinality: 'many' }] }, people.zen);
    expect(r.body.added.predicates).toEqual(['session_file']);
    expect((await t.get('/v0/predicates')).body.find((p: any) => p.id === 'session_file').subject_kinds).toEqual(['session', 'project']);
  });
});

describe('sync', () => {
  it('writes entries only their account sees, and nothing when nothing changed', async () => {
    const body = [session('s1', ['p1'], { session_started_at: '2026-12-26', session_file: ['a.ts', 'b.ts'] }), project('p1', 'Rebox')];
    const r = await sync(people.zen, 'me', body);
    expect(r).toMatchObject({ status: 200, body: { written: 6, deleted: 0 } });
    const [s, p] = r.body.entries.map((e: any) => e.id);
    expect(s).toMatch(/^local:session:u/);
    expect(await sync(people.zen, 'me', body)).toMatchObject({ body: { written: 0, deleted: 0, entries: r.body.entries } });
    const view = await factsOf(people.zen, s);
    expect(values(view, 'worked_on')).toEqual([p]);
    expect(values(view, 'session_file').sort()).toEqual(['a.ts', 'b.ts']);
    for (const who of [people.ana, people.mem, admin, {}]) expect(await factsOf(who as Head, s)).toBeNull();
  });

  it('replaces what is named, leaves the rest, and clears with null or []', async () => {
    const r = await sync(people.zen, 'me', [{ kind: 'session', key: 's1', fields: { session_file: ['b.ts', 'c.ts'], session_started_at: null } }]);
    expect(r.body).toMatchObject({ written: 1, deleted: 2 });
    const id = r.body.entries[0].id;
    let view = await factsOf(people.zen, id);
    expect(values(view, 'session_file').sort()).toEqual(['b.ts', 'c.ts']);
    expect(values(view, 'session_started_at')).toEqual([]);
    expect(view.name).toBe('s1');
    expect(values(view, 'worked_on')).toHaveLength(1);
    await sync(people.zen, 'me', [{ kind: 'session', key: 's1', links: { worked_on: [] } }]);
    view = await factsOf(people.zen, id);
    expect(values(view, 'worked_on')).toEqual([]);
  });

  it('names the entry at fault and writes nothing', async () => {
    const r = await sync(people.zen, 'me', [
      project('fine'),
      session('bad', ['nowhere']),
      { kind: 'session', key: 'nameless' },
      { kind: 'spaceship', key: 'x', fields: { name: 'x' } },
    ]);
    expect([r.status, r.body.details.map((d: any) => d.index)]).toEqual([400, [3]]);
    const again = await sync(people.zen, 'me', [project('fine'), session('bad', ['nowhere']), { kind: 'session', key: 'nameless' }, session('typed', [], { session_started_at: 7 })]);
    expect(again.body.details.map((d: any) => [d.index, d.message])).toEqual([
      [1, 'worked_on: project "nowhere" is not known; send it first or in the same request'],
      [2, 'needs a name'],
    ]);
    const typed = await sync(people.zen, 'me', [project('fine'), session('typed', [], { session_started_at: 7 })]);
    expect(typed.body.details).toEqual([{ index: 1, message: 'value must be a string' }]);
    const long = await sync(people.zen, 'me', [project('fine', 'x'.repeat(3000))]);
    expect(long.body.details[0].index).toBe(0);
    expect((await sync(people.zen, 'me', [{ ...session('s9'), links: { worked_on: [{ kind: 'project', key: 'fine' }] } }])).status).toBe(400);
  });

  it('two people who sync one project for the team write about one entry, and each takes back only their own', async () => {
    const a = await sync(people.zen, 'team', [project('repo', 'Repo'), session('z1', ['repo'])]);
    const b = await sync(people.ana, 'team', [project('repo', 'Repo by Ana'), session('a1', ['repo'])]);
    const id = a.body.entries[0].id;
    expect(b.body.entries[0].id).toBe(id);
    const view = await factsOf(people.ana, id);
    expect(view.incoming).toHaveLength(2);
    expect(view.facts.find((f: any) => f.predicate === 'name').by).toEqual({ id: 'ana', name: 'ana' });
    expect(await factsOf(people.mem, id)).toBeNull();
    expect((await t.get('/v0/edits', people.zen)).body.events.filter((e: any) => e.layer === 'firm/sessions')).toEqual([]);
    await sync(people.ana, 'team', [], { remove: [{ kind: 'project', key: 'repo' }] });
    const left = await factsOf(people.zen, id);
    expect([left.name, left.incoming.length]).toEqual(['Repo', 1]);
    const gone = await sync(people.zen, 'team', [], { remove: [{ kind: 'project', key: 'repo' }, { kind: 'session', key: 'never' }] });
    expect(gone.status).toBe(200);
    expect(await factsOf(people.zen, id)).toBeNull();
  });

  it('an entry sent to the team shows what the request says and nothing else, and links to it follow', async () => {
    const mine = await sync(people.zen, 'me', [project('mv', 'Moving'), session('mv-a', ['mv'], { session_file: ['x'] }), session('mv-b', ['mv'])]);
    const [p, a, b] = mine.body.entries.map((e: any) => e.id);
    const refused = await sync(people.zen, 'team', [session('mv-a', ['mv'])]);
    expect(refused.body.details[0].message).toContain('only you can see project "mv"');

    // A name is asked for again too: nothing goes to the team unsaid.
    expect((await sync(people.zen, 'team', [{ kind: 'project', key: 'mv' }])).body.details[0].message).toBe('needs a name');
    expect((await factsOf(people.zen, p)).name).toBe('Moving');

    const shared = await sync(people.zen, 'team', [project('mv', 'Moving'), session('mv-a', ['mv'])]);
    expect(shared.status).toBe(200);
    const [p2, a2] = shared.body.entries.map((e: any) => e.id);
    expect([await factsOf(people.zen, p), await factsOf(people.zen, a)]).toEqual([null, null]);
    const seen = await factsOf(people.ana, a2);
    expect([seen.name, values(seen, 'session_file'), values(seen, 'worked_on')]).toEqual(['mv-a', [], [p2]]);
    expect(values(await factsOf(people.zen, b), 'worked_on')).toEqual([p2]);
    expect((await factsOf(people.ana, p2)).incoming).toHaveLength(1);

    const back = await sync(people.zen, 'me', [{ kind: 'project', key: 'mv' }, { kind: 'session', key: 'mv-a' }]);
    expect(back.body.entries.map((e: any) => e.id)).toEqual([p, a]);
    expect([await factsOf(people.ana, p2), await factsOf(people.ana, a2)]).toEqual([null, null]);
    expect(values(await factsOf(people.zen, a), 'worked_on')).toEqual([p]);
    expect(values(await factsOf(people.zen, b), 'worked_on')).toEqual([p]);
    const left = await t.owner`select subject from claim where layer_id = 'firm/sessions' and source_ref like 'sync:zen%' and (subject = any(${[p2, a2]}) or object_id = any(${[p2, a2]}))`;
    expect(left).toHaveLength(0);
  });

  it('moves only the project: the team session loses its link to what became private', async () => {
    const r = await sync(people.zen, 'team', [project('half'), session('half-s', ['half'])]);
    await sync(people.zen, 'me', [{ kind: 'project', key: 'half' }]);
    expect(await factsOf(people.zen, r.body.entries[0].id)).toBeNull();
    expect(values(await factsOf(people.ana, r.body.entries[1].id), 'worked_on')).toEqual([]);
  });

  it('is closed to a member for the team, and to raw claims that pose as it', async () => {
    expect((await sync(people.mem, 'team', [project('x')])).status).toBe(403);
    expect((await sync(people.mem, 'me', [project('x')])).status).toBe(200);
    const posed = await t.post('/v0/me/claims', { layer: 'firm/sessions', claims: [{ ...nameClaim('local:project:t-posed', 'Posed'), source_ref: 'sync:zen' }] }, people.ana);
    expect(posed.status).toBe(400);
    expect((await t.post('/v0/sync', { source: 'crm', visibility: 'me', entries: [project('x')] }, people.zen)).status).toBe(400);
  });

  it('holds up to many at once', async () => {
    const all = Array.from({ length: 8 }, (_, i) => sync(i % 2 ? people.zen : people.ana, 'team', [project('busy'), session(`busy-${i}`, ['busy'])]));
    expect((await Promise.all(all)).map((r) => r.status)).toEqual(Array(8).fill(200));
    const big = Array.from({ length: 499 }, (_, i) => session(`big-${i}`, ['big']));
    expect((await sync(people.zen, 'me', [project('big'), ...big])).body.written).toBe(1 + 499 * 2);
  });

  it('leaves out what was taken down, and keeps the rest', async () => {
    const known = uid('company', 'down');
    await t.write('public/live', [nameClaim(known, 'Down'), { subject: { id: known }, predicate: 'domain', value: 'down.example', source_ref: 'd' }]);
    expect((await t.post(`/v0/entities/${known}/remove`, { reason: 'asked' }, people.zen)).status).toBe(200);
    const r = await sync(people.zen, 'team', [{ kind: 'company', key: 'down', fields: { name: 'Down again', domain: 'https://www.Down.example/' } }, project('stays')]);
    expect(r.status).toBe(200);
    expect(await factsOf(people.zen, r.body.entries[0].id)).toBeNull();
    expect((await factsOf(people.zen, r.body.entries[1].id)).name).toBe('stays');
  });
});

describe('app keys', () => {
  it('write one source, and open nothing else', async () => {
    const app = await key(people.zen, { name: 'Mac', source: 'sessions' });
    expect((await sync(app, 'me', [project('by-app')])).status).toBe(200);
    expect((await sync(app, 'team', [project('by-app')])).status).toBe(403);
    expect((await t.post('/v0/sync', { source: 'other', visibility: 'me', entries: [project('x')] }, app)).status).toBe(403);
    expect((await t.post('/v0/me/claims', { layer: 'user/zen/lists', claims: [] }, app)).status).toBe(403);
    expect((await t.post('/v0/me/forget', { layer: 'user/zen/lists', claims: [{ subject: 'x' }] }, app)).status).toBe(403);
    for (const path of ['/v0/me', '/v0/me/apps', '/v0/admin/users', '/v0/crm/me', '/v0/settings', '/v0/connections']) expect([path, (await t.get(path, app)).status]).toEqual([path, 403]);
    expect((await t.post('/v0/me/apps', { name: 'more', source: 'x' }, app)).status).toBe(403);
    expect((await t.get('/v0/server', app)).body.you).toMatchObject({ id: 'zen', app: { name: 'Mac', source: 'sessions', team: false, reads: 'own' }, layers: ['user/zen/sessions'] });
  });

  it('read as much as was chosen', async () => {
    await t.post('/v0/me/claims', { layer: 'user/zen/notes', claims: [{ subject: { mint: { id: `${(await t.get('/v0/server', people.zen)).body.you.local_ids && `local:project:${(await t.get('/v0/server', people.zen)).body.you.local_ids}note`}`, kind: 'project' } }, predicate: 'name', value: 'Diary', source_ref: 'n' }] }, people.zen);
    await t.post('/v0/me/claims', { layer: 'firm/deals', claims: [{ subject: { mint: { id: 'local:project:t-deal', kind: 'project' } }, predicate: 'name', value: 'Deal', source_ref: 'n' }] }, people.zen);
    const found = async (app: Head) => (await t.post('/v0/query', { find: 'project', where: [], limit: 200 }, app)).body.results.map((r: any) => r.name).filter((n: string) => ['Diary', 'Deal', 'by-app'].includes(n)).sort();
    expect(await found(await key(people.zen, { name: 'own', source: 'sessions' }))).toEqual(['by-app']);
    expect(await found(await key(people.zen, { name: 'team', source: 'sessions', reads: 'team' }))).toEqual(['Deal', 'by-app']);
    expect(await found(await key(people.zen, { name: 'me', reads: 'me' }))).toEqual(['Deal', 'Diary', 'by-app']);
  });

  it('propose or make changes to the public graph, when they were made for it', async () => {
    const [acme, other] = [uid('company', 'edits'), uid('company', 'edits')];
    await t.write('public/live', [nameClaim(acme, 'Edits Inc')]);
    const change = (value: string, more: object = {}) => ({ changes: [{ op: 'set', subject: { id: acme }, predicate: 'description', value }], note: 'seen', ...more });
    const none = await key(people.zen, { name: 'none', reads: 'me' });
    for (const r of [await t.post('/v0/edits', change('x'), none), await t.get('/v0/suggestions', none), await t.get('/v0/suggestions/1', none), await t.post('/v0/suggestions/1/withdraw', {}, none)]) expect(r.status).toBe(403);

    // An owner's key that only proposes does not decide either.
    const suggests = await key(people.zen, { name: 'suggests', edits: 'suggest' });
    expect((await t.get('/v0/server', suggests)).body.you).toMatchObject({ can: { suggest: true, publish: false, review: false, team: false }, app: { edits: 'suggest' } });
    const filed = await t.post('/v0/edits', { ...change('Proposed'), new: { a: { kind: 'company' } }, changes: [...change('Proposed').changes, { op: 'set', subject: { new: 'a' }, predicate: 'name', value: 'Edits Two' }] }, suggests);
    expect(filed).toMatchObject({ status: 202, body: { published: false } });
    const { id } = filed.body.suggestion;
    expect((await t.get(`/v0/suggestions/${id}`, suggests)).body).toMatchObject({ status: 'open', entities: null });
    expect((await t.post(`/v0/suggestions/${id}/accept`, {}, suggests)).status).toBe(403);
    expect((await t.get(`/v0/suggestions/${id}`, people.ana)).status).toBe(404);
    const accepted = await t.post(`/v0/suggestions/${id}/accept`, {}, people.zen);
    expect((await t.get(`/v0/suggestions/${id}`, suggests)).body).toMatchObject({ status: 'accepted', entities: accepted.body.entities });
    expect((await factsOf(people.zen, accepted.body.entities.a)).name).toBe('Edits Two');

    const publishes = await key(people.ana, { name: 'publishes', edits: 'publish' });
    expect((await t.post('/v0/edits', change('Published'), publishes)).body).toMatchObject({ published: true });
    expect(values(await factsOf(people.zen, acme), 'description')).toEqual(['Published']);
    expect((await t.post(`/v0/entities/${acme}/duplicate`, { of: other }, publishes)).status).toBe(403);
    // It goes as far as its account does, now.
    await t.patch('/v0/admin/users/ana', { role: 'member' }, people.zen);
    expect((await t.post('/v0/edits', change('Too far'), publishes)).status).toBe(202);
    expect((await t.post('/v0/me/apps', { name: 'more', edits: 'publish' }, people.ana)).status).toBe(403);
    await t.patch('/v0/admin/users/ana', { role: 'editor' }, people.zen);
  });

  it('follow the role, and end with the account or by hand', async () => {
    const app = await key(people.ana, { name: 'Laptop', source: 'sessions', team: true });
    expect((await sync(app, 'team', [project('ana-app')])).status).toBe(200);
    await t.patch('/v0/admin/users/ana', { role: 'member' }, people.zen);
    expect((await sync(app, 'team', [project('ana-app')])).status).toBe(403);
    await t.patch('/v0/admin/users/ana', { role: 'editor' }, people.zen);
    const [{ id }] = (await t.get('/v0/me/apps', people.ana)).body;
    expect((await t.del(`/v0/me/apps/${id}`, people.zen)).status).toBe(404);
    expect((await t.del(`/v0/me/apps/${id}`, people.ana)).status).toBe(200);
    expect((await sync(app, 'team', [project('ana-app')])).status).toBe(401);
  });
});

describe('the live stream', () => {
  /** Reads events until `done`, then hangs up. */
  async function follow(who: Head, path = '/v0/live') {
    const ctl = new AbortController();
    const res = await t.app.request(path, { headers: who, signal: ctl.signal });
    const reader = res.body!.getReader();
    let text = '';
    const events: { event: string; data: any }[] = [];
    async function until(done: (all: typeof events) => boolean, ms = 6000) {
      const end = Date.now() + ms;
      while (!done(events)) {
        const left = end - Date.now();
        if (left <= 0) throw new Error(`waited too long; got ${JSON.stringify(events)}`);
        const r = await Promise.race([reader.read(), new Promise<null>((ok) => setTimeout(() => ok(null), left))]);
        if (!r) continue;
        if (r.done) break;
        text += new TextDecoder().decode(r.value);
        for (let i; (i = text.indexOf('\n\n')) >= 0; text = text.slice(i + 2)) {
          const lines = text.slice(0, i).split('\n');
          const get = (f: string) => lines.find((l) => l.startsWith(`${f}: `))?.slice(f.length + 2);
          if (get('data')) events.push({ event: get('event')!, data: JSON.parse(get('data')!) });
        }
      }
      return events;
    }
    return { status: res.status, until, stop: async () => { ctl.abort(); await reader.cancel().catch(() => {}); } };
  }
  const subjects = (events: { event: string; data: any }[]) => events.flatMap((e) => (e.event === 'changes' ? e.data.changes.map((c: any) => c.subject) : []));

  it('shows each caller what they may see, and nobody else’s', async () => {
    const [zen, ana, visitor] = await Promise.all([follow(people.zen), follow(people.ana), follow({})]);
    await Promise.all([zen, ana, visitor].map((f) => f.until((e) => e.length > 0)));
    const own = (await sync(people.zen, 'me', [project('live-own')])).body.entries[0].id;
    const team = (await sync(people.zen, 'team', [project('live-team')])).body.entries[0].id;
    const pub = uid('person');
    await t.write('public/live', [nameClaim(pub, 'Public')]);
    expect(subjects(await zen.until((e) => subjects(e).includes(pub)))).toEqual([own, team, pub]);
    expect(subjects(await ana.until((e) => subjects(e).includes(pub)))).toEqual([team, pub]);
    expect(subjects(await visitor.until((e) => subjects(e).includes(pub)))).toEqual([pub]);
    await Promise.all([zen, ana, visitor].map((f) => f.stop()));
  });

  it('goes on after a break without a gap, even past a write that took longer than the next', async () => {
    const first = await follow(people.zen);
    const cursor = (await first.until((e) => e.length > 0))[0]!.data.cursor;
    await first.stop();
    // Of another kind than the fast one: entities are counted by kind in one of eight rows, picked by
    // connection, and two writes that meet on a row wait for each other.
    const slow = uid('company', 'slow');
    await t.write('public/live', [nameClaim(uid('person'), 'warm up')]);
    let release!: () => void;
    const held = new Promise<void>((ok) => (release = ok));
    let started!: () => void;
    const running = new Promise<void>((ok) => (started = ok));
    const writing = t.owner.begin(async (tx) => {
      await tx`select rebox_set_view('{public/live}', '{public/live}')`;
      await tx`insert into entity (id, kind, home_layer) values (${slow}, 'company', 'public/live')`;
      await tx`insert into claim (layer_id, subject, predicate, value, source_ref) values ('public/live', ${slow}, 'name', '"Slow"', 's')`;
      started();
      await held;
    });
    await running;
    const fast = uid('person', 'fast');
    await t.write('public/live', [nameClaim(fast, 'Fast')]);
    const second = await follow(people.zen, `/v0/live?after=${cursor}`);
    await second.until((e) => e.length > 1);
    expect(subjects(await second.until(() => true))).not.toContain(fast);
    setTimeout(release, 300);
    const got = subjects(await second.until((e) => subjects(e).includes(fast)));
    await writing;
    expect(got.filter((s) => s === slow || s === fast).sort()).toEqual([fast, slow].sort());
    await second.stop();
  });

  it('starts over with a cursor from elsewhere, and refuses nonsense', async () => {
    const f = await follow(people.zen, '/v0/live?after=99999999999.5');
    expect((await f.until((e) => e.length > 0))[0]!.event).toBe('reset');
    await f.stop();
    expect((await t.get('/v0/live?after=soon', people.zen)).status).toBe(400);
  });

  it('ends when the key does', async () => {
    const made = await t.post('/v0/me/apps', { name: 'Short', source: 'sessions' }, people.zen);
    const f = await follow({ authorization: `Bearer ${made.body.key}` });
    await f.until((e) => e.length > 0);
    await t.del(`/v0/me/apps/${made.body.id}`, people.zen);
    await sync(people.zen, 'me', [project('after-end')]);
    const events = await f.until((e) => e.some((x) => x.event === 'bye'));
    expect(events.at(-1)).toEqual({ event: 'bye', data: { reason: 'signed_out' } });
    expect(subjects(events)).toEqual([]);
  });

  it('has an end to how many one address opens', async () => {
    const all = await Promise.all(Array.from({ length: 11 }, () => follow({})));
    expect(all.map((f) => f.status).sort()).toEqual([...Array(10).fill(200), 429]);
    await Promise.all(all.map((f) => f.stop()));
    await new Promise((ok) => setTimeout(ok, 50));
    const again = await follow({});
    expect(again.status).toBe(200);
    await again.stop();
  });

  it('asks the database nothing while nobody listens', async () => {
    const live = createLive(t.db, 5);
    const quiet = new AbortController();
    setTimeout(() => quiet.abort(), 40);
    await live.next(1000, quiet.signal);
    live.stop();
    expect(await live.next(1000, new AbortController().signal)).toBe(false);
  });
});
