import { beforeAll, describe, expect, it } from 'vitest';
import type { GraphRole } from '../src/auth.js';
import { ADMIN, mint, nameClaim, ref, setupApp, uid } from './helpers.js';

const t = setupApp({ env: 'prod' });
const admin = { authorization: `Bearer ${ADMIN}` };
const tag = `${process.pid}`;
const auth = {} as Record<GraphRole, Record<string, string>>;
beforeAll(async () => {
  for (const role of ['member', 'editor', 'steward', 'owner'] as const) {
    auth[role] = { authorization: `Bearer ${(await t.post('/v0/admin/users', { id: `rm_${role}_${tag}`, name: role, role }, admin)).body.token}` };
  }
});

let n = 0;
/** A person with a handle, known to a bot, to people, to the Team, to one member and to an article. */
async function known() {
  const secret = `Vanish${tag}x${++n}`;
  const handle = `${secret.toLowerCase()}`;
  const [person, twin, company] = [uid('person'), uid('person'), uid('company')];
  await t.write('public/test', [
    nameClaim(person, secret),
    nameClaim(twin, `${secret} II`),
    nameClaim(company, `Kept ${n}`),
    { subject: ref(person), predicate: 'x_handle', value: handle, source_ref: `x:${person}` },
    { subject: ref(person), predicate: 'website', value: `https://kept${tag}x${n}.example`, source_ref: `w:${person}` },
    { subject: ref(person), predicate: 'worked_at', object: ref(company), source_ref: `j:${person}` },
  ]);
  await t.post('/v0/admin/merge', { from: twin, into: person }, admin);
  await t.post('/v0/edits', { changes: [{ op: 'set', subject: { id: person }, predicate: 'headline', value: `${secret} headline` }] }, auth.editor);
  await t.post('/v0/edits', { changes: [{ op: 'set', subject: { id: person }, predicate: 'location', value: `${secret} town` }], note: secret }, auth.member);
  await t.post('/v0/me/claims', { layer: 'firm/crm', claims: [{ subject: { id: person }, predicate: 'description', value: `${secret} deal`, source_ref: 'people' }] }, auth.editor);
  await t.post('/v0/me/claims', { layer: `user/rm_member_${tag}/notes`, claims: [{ subject: { id: person }, predicate: 'description', value: `${secret} note`, source_ref: 'people' }] }, auth.member);
  await t.post('/v0/crm/team/notes', { body: `Met ${secret}`, entries: [person] }, auth.editor);
  await t.post('/v0/crm/me/tasks', { title: `Call ${secret}`, entries: [person] }, auth.member);
  await t.owner`insert into entity_wiki (entity_id, content_md, model, input_seq, generated_by) values (${company}, ${`Founded by ${secret}`}, 'm', 1, 'api')`;
  await t.owner`insert into resolution_log (source, source_ref, kind, identity, decision, entity_id, confidence) values ('t', 'r', 'person', ${t.owner.json({ name: secret })}, 'minted', ${person}, 1)`;
  await t.owner`insert into frontier (source, key, kind, label, payload) values (${`x_${n}`}, ${`99${n}`}, 'person', ${`@${secret}`}, ${t.owner.json({ name: secret })})`;
  return { secret, handle, person, twin, company };
}

/** Every row of every table that mentions the word. */
async function traces(word: string) {
  const tables = await t.owner<{ name: string }[]>`select tablename as name from pg_tables where schemaname = 'public'`;
  const hits: string[] = [];
  for (const { name } of tables) {
    const [row] = await t.owner<{ n: number }[]>`select count(*)::int as n from ${t.owner(name)} x where x::text ilike ${`%${word}%`}`;
    if (row!.n) hits.push(name);
  }
  return hits.sort();
}

describe('taking an entry down', () => {
  it('leaves no trace in any table, in any layer, and keeps its neighbours', async () => {
    const k = await known();
    expect(await traces(k.secret)).toEqual(['claim', 'crm_event', 'crm_note', 'crm_record', 'crm_task', 'edit', 'entity_wiki', 'frontier', 'resolution_log', 'search_name', 'suggestion']);
    const r = await t.post(`/v0/entities/${k.twin}/remove`, { reason: 'asked by email' }, auth.owner);
    expect(r).toMatchObject({ status: 200, body: { entities: 2 } });
    expect(await traces(k.secret)).toEqual([]);
    for (const id of [k.person, k.twin]) expect((await t.get(`/v0/entities/${id}`)).status).toBe(404);
    const company = (await t.get(`/v0/entities/${k.company}`)).body;
    expect(company.name).toMatch(/^Kept/);
    expect(company.incoming).toEqual([]);
    const [done] = (await t.get('/v0/removals?status=done', auth.steward)).body;
    expect(done).toMatchObject({ entity: { id: k.person, kind: 'person', name: null }, reason: 'asked by email', decided_by: { id: `rm_owner_${tag}` } });
  });

  it('takes it out of the fields of other entries, and leaves the rest of the field', async () => {
    const [k, other] = [await known(), await known()];
    const field = async (type: string) => (await t.post('/v0/crm/team/fields', { kind: 'company', name: `${type} ${k.secret}`, type }, auth.steward)).body.id as string;
    const [one, many] = [await field('entry'), await field('entries')];
    const set = (values: object) => t.patch(`/v0/crm/team/entries/${k.company}`, { values }, auth.editor);
    expect((await set({ [one]: k.person, [many]: [k.person, other.person] })).status).toBe(200);
    await t.post(`/v0/entities/${k.person}/remove`, { reason: 'asked by email' }, auth.owner);
    expect((await t.get(`/v0/crm/team/entries/${k.company}`, auth.editor)).body.values).toEqual({ [many]: [other.person] });
    expect((await traces(k.person)).filter((table) => table.startsWith('crm_'))).toEqual([]);
  });

  it('a bot that finds the person again writes nothing, under any id', async () => {
    const k = await known();
    await t.post(`/v0/entities/${k.person}/remove`, { reason: 'x' }, auth.owner);
    const again = await t.write('public/test', [
      nameClaim(k.person, k.secret),
      { subject: ref(k.person), predicate: 'worked_at', object: ref(k.company), source_ref: `j:${k.person}` },
      { subject: ref(k.company), predicate: 'headcount', value: 5, source_ref: `h:${k.company}` },
    ]);
    expect(again.body).toEqual({ written: 1, minted: 0, removed: 2 });
    const fresh = uid('person');
    const other = await t.write('public/other', [
      nameClaim(fresh, k.secret),
      { subject: mint(fresh), predicate: 'x_handle', value: k.handle, source_ref: 'h' },
      { subject: mint(fresh), predicate: 'worked_at', object: ref(k.company), source_ref: 'j' },
    ]);
    expect(other.body).toEqual({ written: 0, minted: 0, removed: 3 });
    expect((await t.write('public/other', [nameClaim(fresh, k.secret)])).body).toEqual({ written: 0, minted: 0, removed: 1 });
    await t.owner`insert into resolution_log (source, source_ref, kind, identity, decision, entity_id, confidence) values ('t', 'r', 'person', ${t.owner.json({ name: k.secret })}, 'minted', ${fresh}, 1)`;
    expect(await traces(k.secret)).toEqual([]);
  });

  it('a bot that finds only the name again waits for an owner, who can let a namesake in', async () => {
    const k = await known();
    await t.post(`/v0/entities/${k.person}/remove`, { reason: 'asked by email' }, auth.owner);
    const [back, namesake] = [uid('person'), uid('person')];
    const add = (id: string, name: string) =>
      t.write('public/test', [
        { ...nameClaim(id, name), evidence: [{ url: `https://source.example/${id}` }] },
        { subject: mint(id), predicate: 'worked_at', object: ref(k.company), source_ref: `j:${id}` },
      ]);
    const before = (await t.get('/v0/server', auth.steward)).body.you.waiting;
    for (const id of [back, back, namesake]) expect((await add(id, `  ${k.secret.toUpperCase()}. `)).body).toEqual({ written: 0, minted: 0, removed: 2 });
    expect((await t.get('/v0/server', auth.steward)).body.you.waiting).toBe(before + 2);
    expect(await traces(k.secret)).toEqual([]);

    const held = (await t.get('/v0/removals?status=held', auth.steward)).body;
    const row = (id: string) => held.find((r: any) => r.entity.id === id);
    expect(row(back)).toMatchObject({ reason: 'asked by email', entity: { name: null }, found_by: { url: `https://source.example/${back}` } });
    expect((await t.post(`/v0/removals/${row(back).id}/keep-out`, {}, auth.owner)).status).toBe(200);
    expect((await t.post(`/v0/removals/${row(back).id}/keep-out`, {}, auth.owner)).status).toBe(404);
    expect((await t.post(`/v0/removals/${row(namesake).id}/lift`, {}, auth.owner)).status).toBe(200);
    expect((await add(back, k.secret)).body.removed).toBe(2);
    expect((await add(namesake, k.secret)).body).toEqual({ written: 2, minted: 1 });
    expect((await t.get('/v0/server', auth.steward)).body.you.waiting).toBe(before);
  });

  it('a person can add somebody else with the same name, and so can a bot for another kind', async () => {
    const k = await known();
    await t.post(`/v0/entities/${k.person}/remove`, { reason: 'x' }, auth.owner);
    const add = { new: { p: { kind: 'person' } }, changes: [{ op: 'set', subject: { new: 'p' }, predicate: 'name', value: k.secret }] };
    const asked = await t.post('/v0/edits', add, auth.editor);
    expect([asked.status, asked.body.error]).toEqual([409, 'taken_down']);
    // A member learns nothing.
    expect((await t.post('/v0/edits', { ...add, note: 'met them' }, auth.member)).status).toBe(202);
    expect((await t.post('/v0/edits', { ...add, taken_down: true }, auth.editor)).body.published).toBe(true);
    expect((await t.post('/v0/edits', add, auth.editor)).body.published).toBe(true);
    expect((await t.write('public/test', [nameClaim(uid('company'), k.secret)])).body).toEqual({ written: 1, minted: 1 });
  });

  it('does not take down others who share a website, or block them', async () => {
    const k = await known();
    await t.post(`/v0/entities/${k.person}/remove`, { reason: 'x' }, auth.owner);
    const colleague = uid('person');
    const r = await t.write('public/test', [nameClaim(colleague, 'Colleague'), { subject: ref(colleague), predicate: 'website', value: `https://kept${tag}x${n}.example`, source_ref: 'w' }]);
    expect(r.body).toEqual({ written: 2, minted: 1 });
  });

  it('a person gets an answer when they try to add it back, until an owner lifts it', async () => {
    const k = await known();
    const { removal_id } = (await t.post(`/v0/entities/${k.person}/remove`, { reason: 'x' }, auth.owner)).body;
    const add = {
      new: { p: { kind: 'person' } },
      changes: [
        { op: 'set', subject: { new: 'p' }, predicate: 'name', value: 'Back' },
        { op: 'set', subject: { new: 'p' }, predicate: 'x_handle', value: k.handle },
      ],
      note: 'n',
    };
    expect((await t.post('/v0/edits', add, auth.editor)).body.error).toBe('removed');
    // A member is not told: the answer would say who asked to be removed. The steward who accepts it is.
    const { suggestion } = (await t.post('/v0/edits', add, auth.member)).body;
    expect((await t.post(`/v0/suggestions/${suggestion.id}/accept`, {}, auth.steward)).body.error).toBe('removed');
    await t.post(`/v0/removals/${removal_id}/lift`, {}, auth.owner);
    expect((await t.post('/v0/edits', add, auth.editor)).body.published).toBe(true);
  });
});

describe('asking for a removal', () => {
  it('waits for a decision, and is closed by the takedown', async () => {
    const k = await known();
    const before = (await t.get('/v0/server', auth.steward)).body.you.waiting;
    const r = await t.post(`/v0/entities/${k.person}/removal-request`, { reason: 'This is me' }, auth.member);
    expect(r.status).toBe(201);
    expect((await t.post(`/v0/entities/${k.person}/removal-request`, { reason: 'again' }, auth.member)).body).toEqual(r.body);
    expect((await t.get('/v0/server', auth.steward)).body.you.waiting).toBe(before + 1);
    const mine = (await t.get('/v0/removals', auth.steward)).body.find((x: any) => x.id === r.body.id);
    expect(mine).toMatchObject({ entity: { name: k.secret }, reason: 'This is me', requested_by: { name: 'member' } });
    await t.post(`/v0/entities/${k.person}/remove`, { reason: 'done' }, auth.owner);
    expect((await t.get('/v0/removals', auth.steward)).body.some((x: any) => x.id === r.body.id)).toBe(false);
  });

  it('can be dismissed by a steward', async () => {
    const k = await known();
    const { id } = (await t.post(`/v0/entities/${k.person}/removal-request`, { reason: 'joke' }, auth.member)).body;
    expect((await t.post(`/v0/removals/${id}/dismiss`, {}, auth.steward)).status).toBe(200);
    expect((await t.post(`/v0/removals/${id}/dismiss`, {}, auth.steward)).status).toBe(404);
    expect((await t.get(`/v0/entities/${k.person}`)).status).toBe(200);
  });
});
