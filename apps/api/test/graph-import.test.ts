import { beforeAll, describe, expect, it } from 'vitest';
import type { GraphRole } from '../src/auth.js';
import { ADMIN, nameClaim, setupApp, uid } from './helpers.js';

const t = setupApp({ env: 'prod' });
const admin = { authorization: `Bearer ${ADMIN}` };
const tag = `${process.pid}g`;
type Auth = Record<string, string>;
let editor: Auth;
let other: Auth;
let steward: Auth;
let member: Auth;
const editorId = `gi_editor_${tag}`;

async function sign(id: string, role: GraphRole): Promise<Auth> {
  return { authorization: `Bearer ${(await t.post('/v0/admin/users', { id, name: id, role }, admin)).body.token}` };
}
async function ok(r: Promise<{ status: number; body: any }>): Promise<any> {
  const { status, body } = await r;
  expect([status < 300, body]).toEqual([true, body]);
  return body;
}
let n = 0;
const newImport = () => `import-${tag.padStart(16, '0')}${n++}`;
const send = (id: string, spec: object, rows: string[][], more: object = {}, who = editor) => t.post(`/v0/imports/${id}/rows`, { ...spec, offset: 0, rows, ...more }, who);
const undo = (id: string, who = editor) => t.post(`/v0/edits/${id}/undo`, {}, who);
const counts = async () => {
  const [row] = await t.owner`select (select count(*)::int from claim) as claims, (select count(*)::int from entity) as entities`;
  return row;
};
const find = async (kind: string, name: string) => (await t.owner<{ id: string }[]>`
  select distinct c.subject as id from claim c join entity e on e.id = c.subject where c.predicate = 'name' and c.value_text = ${name} and e.kind = ${kind}`).map((r) => r.id);
const entity = (id: string) => ok(t.get(`/v0/entities/${id}`));
const fact = (view: any, predicate: string) => view.facts.filter((f: any) => f.predicate === predicate).map((f: any) => f.value);

const novel = `novel${uid('x').replace(/[^a-z]/g, '')}`;
const poet = `poet${uid('x').replace(/[^a-z]/g, '')}`;
const style = `style${uid('x').replace(/[^a-z]/g, '')}`;
const year = `year_${tag}`;
const wrote = `penned_${tag}`;
const inStyle = `in_style_${tag}`;
const spec = {
  kind: novel,
  mapping: [{ to: 'name' }, { to: 'link_from', predicate: wrote, kind: poet, by: 'name' }, { to: 'fact', predicate: year }, { to: 'link', predicate: inStyle, by: 'name' }],
  options: { match_names: true },
};
const rows = [
  ['Small Gods', 'Terry P', '1992', 'Fantasy; Humour'],
  ['Mort', 'terry p', '1987', 'fantasy'],
  ['The Dispossessed', 'Ursula K', 'soon', ''],
  ['', 'Nobody', '1', ''],
];

beforeAll(async () => {
  editor = await sign(editorId, 'editor');
  other = await sign(`gi_other_${tag}`, 'editor');
  steward = await sign(`gi_steward_${tag}`, 'steward');
  member = await sign(`gi_member_${tag}`, 'member');
  const name = (await t.owner`select id, subject_kinds, object_kind, cardinality, meta from predicate where id = 'name'`)[0] as any;
  await ok(
    t.post(
      '/v0/admin/predicates',
      {
        predicates: [
          { ...name, subject_kinds: [...name.subject_kinds, novel, poet, style] },
          { id: year, subject_kinds: [novel], object_kind: null, cardinality: 'one', meta: { label: 'Year', value_type: 'int' } },
          { id: wrote, subject_kinds: [poet], object_kind: novel, cardinality: 'many', meta: {} },
          { id: inStyle, subject_kinds: [novel], object_kind: style, cardinality: 'many', meta: {} },
        ],
      },
      admin,
    ),
  );
});

describe('importing a CSV into the public graph', () => {
  it('previews, publishes, repeats safely and is taken back by one undo', async () => {
    const before = await counts();
    const p = await ok(t.post('/v0/imports/preview', { ...spec, rows }, editor));
    expect(p.rows.map((r: any) => [r.action, r.adds.map((a: any) => a.name)])).toEqual([
      ['create', ['Terry P', 'Fantasy', 'Humour']],
      ['create', ['terry p', 'fantasy']],
      ['create', ['Ursula K']],
      ['skip', []],
    ]);
    expect(p.rows[2].problems).toEqual(['Year: "soon" cannot be read']);
    expect(await counts()).toEqual(before);

    const id = newImport();
    expect(await ok(send(id, spec, rows))).toEqual({ created: 3, updated: 0, skipped: 1, problems: [{ row: 2, message: 'Year: "soon" cannot be read' }] });
    const after = await counts();
    await ok(send(id, spec, rows));
    expect(await counts()).toEqual(after);

    const [gods] = await find(novel, 'Small Gods');
    const view = await entity(gods!);
    expect(gods).toMatch(/^rbx:/);
    expect(fact(view, year)).toEqual([1992]);
    expect(view.facts.filter((f: any) => f.predicate === inStyle).map((f: any) => f.object.name).sort()).toEqual(['Fantasy', 'Humour']);
    expect(view.incoming.map((f: any) => f.subject.name)).toEqual(['Terry P']);
    expect((await entity((await find(poet, 'Terry P'))[0]!)).facts.filter((f: any) => f.predicate === wrote)).toHaveLength(2);
    const { events } = await ok(t.get(`/v0/entities/${gods}/history`));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'edit', id, by: { id: editorId }, undone: false });

    expect((await undo(id, other)).status).toBe(403);
    expect((await undo(id)).body).toMatchObject({ kept: 0 });
    expect(await counts()).toEqual(before);
    expect((await undo(id)).status).toBe(409);
    expect((await send(id, spec, rows)).status).toBe(409);
  });

  it('fills what is empty, or uses the file; undo puts it back and keeps what someone changed since', async () => {
    const [known, bare] = [uid(novel), uid(novel)];
    await t.write('public/test', [nameClaim(known, `Known ${tag}`), { subject: { id: known }, predicate: year, value: 1900, source_ref: 'y' }, nameClaim(bare, `Bare ${tag}`)]);
    const only = { ...spec, mapping: [spec.mapping[0], spec.mapping[2]] };
    const file = [[`Known ${tag}`, '1901'], [`bare ${tag}`, '1902']];
    const years = async () => [fact(await entity(known), year), fact(await entity(bare), year)];

    const gentle = newImport();
    expect(await ok(send(gentle, only, file))).toMatchObject({ created: 0, updated: 2 });
    expect(await years()).toEqual([[1900], [1902]]);
    expect((await undo(gentle, steward)).status).toBe(200);

    const bold = newImport();
    const replace = { ...only, options: { match_names: true, overwrite: true } };
    await ok(send(bold, replace, file));
    await ok(send(bold, replace, [[`Known ${tag}`, '1903']], { offset: 2 }));
    expect(await years()).toEqual([[1903], [1902]]);
    await ok(t.post('/v0/edits', { changes: [{ op: 'set', subject: { id: bare }, predicate: year, value: 1950 }] }, other));
    expect(await ok(undo(bold))).toMatchObject({ kept: 1 });
    expect(await years()).toEqual([[1900], [1950]]);
  });

  it('undo keeps the name of an entry that something later still mentions', async () => {
    const names = [`Kept Book ${tag}`, `Kept Poet ${tag}`, `Lost Poet ${tag}`] as const;
    const id = newImport();
    await ok(send(id, spec, [[names[0], names[1], '1970', ''], [`Lost Book ${tag}`, names[2], '1971', '']]));
    const [book] = await find(novel, names[0]);
    const [gone] = await find(poet, names[1]);
    const made = await ok(t.post('/v0/edits', { new: { p: { kind: poet } }, changes: [{ op: 'set', subject: { new: 'p' }, predicate: 'name', value: `New Poet ${tag}` }, { op: 'set', subject: { new: 'p' }, predicate: wrote, object: { id: book } }] }, other));
    expect(await ok(undo(id))).toMatchObject({ kept: 1 });
    const view = await entity(book!);
    expect([fact(view, 'name'), fact(view, year), view.incoming.map((f: any) => f.subject.name)]).toEqual([[names[0]], [], [`New Poet ${tag}`]]);
    expect((await t.get(`/v0/entities/${gone}`)).status).toBe(404);
    expect(await find(novel, `Lost Book ${tag}`)).toEqual([]);
    expect((await undo(made.action, steward)).status).toBe(200);
    expect(fact(await entity(book!), 'name')).toEqual([names[0]]);
  });

  it('leaves out new entries with the name of one that was taken down, until told to add them', async () => {
    const jane = `Jane Gone ${tag}`;
    const book = `Gone Book ${tag}`;
    await ok(send(newImport(), spec, [[book, jane, '1980', '']]));
    for (const [kind, name] of [[poet, jane], [novel, book]] as const) await ok(t.post(`/v0/entities/${(await find(kind, name))[0]}/remove`, { reason: 'asked' }, admin));
    const file = [[book.toUpperCase(), '', '', ''], [`Other Book ${tag}`, `jane  gone ${tag}`, '1981', '']];
    const preview = async (options: object) => (await ok(t.post('/v0/imports/preview', { ...spec, options, rows: file }, editor))).rows.map((r: any) => [r.action, r.taken_down.map((x: any) => x.kind), r.adds.length, r.problems]);
    expect(await preview({})).toEqual([['skip', [novel], 0, []], ['create', [poet], 0, []]]);
    expect(await preview({ taken_down: true })).toEqual([['create', [novel], 0, []], ['create', [poet], 1, []]]);

    expect(await ok(send(newImport(), spec, file))).toMatchObject({ created: 1, skipped: 1 });
    const other = (await find(novel, `Other Book ${tag}`))[0]!;
    expect((await entity(other)).incoming).toEqual([]);
    const all = { ...spec, options: { match_names: true, taken_down: true } };
    expect(await ok(send(newImport(), all, file))).toMatchObject({ created: 1, updated: 1, skipped: 0 });
    expect((await entity(other)).incoming).toHaveLength(1);
    // Back on the graph, the name is like any other.
    expect(await preview({ match_names: true })).toEqual([['update', [], 0, []], ['update', [], 0, []]]);
  });

  it('keeps names apart when the person says so, and refuses what is not theirs to import', async () => {
    const id = newImport();
    const twice = [[`Twin ${tag}`, '', '', ''], [`Twin ${tag}`, '', '', '']];
    await ok(send(id, { ...spec, options: {} }, twice, { decisions: { 0: 'new' } }));
    expect(await find(novel, `Twin ${tag}`)).toHaveLength(2);
    expect((await send(id, spec, twice, {}, other)).status).toBe(409);
    await ok(t.patch('/v0/settings', { writes: 'open' }, admin));
    expect((await send(newImport(), spec, twice, {}, member)).status).toBe(403);
    expect((await t.post('/v0/imports/preview', { ...spec, rows: twice }, member)).status).toBe(403);
    await ok(t.patch('/v0/settings', { writes: 'reviewed' }, admin));
    expect((await send('import-1', spec, twice)).status).toBe(400);
    for (const m of [{ to: 'note' }, { to: 'fact', predicate: 'no_such' }, { to: 'link_from', predicate: wrote, kind: style, by: 'name' }]) {
      expect((await send(newImport(), { ...spec, mapping: [{ to: 'name' }, m] }, [['a', 'b']])).status).toBe(400);
    }
    const mail = { kind: 'person', mapping: [{ to: 'name' }, { to: 'fact', predicate: 'email' }] };
    expect((await send(newImport(), mail, [['Ann', 'ann@x.example']])).body.details[0].message).toContain('private');
  });

  it('leaves out who was removed on request, and never touches or shows the Team space', async () => {
    const gone = uid('person');
    const url = `https://linkedin.com/in/gone${tag}`;
    await t.write('public/test', [nameClaim(gone, `Gone ${tag}`), { subject: { id: gone }, predicate: 'linkedin', value: url, source_ref: 'l' }]);
    await ok(t.post(`/v0/entities/${gone}/remove`, { reason: 'asked' }, admin));
    await ok(t.post('/v0/crm/team/entries', { kind: 'person', name: `Secret ${tag}` }, editor));
    const people = { kind: 'person', mapping: [{ to: 'name' }, { to: 'fact', predicate: 'linkedin' }], options: { match_names: true } };
    const file = [[`Gone ${tag}`, url], [`Secret ${tag}`, '']];
    const p = await ok(t.post('/v0/imports/preview', { ...people, rows: file }, editor));
    expect(p.rows.map((r: any) => [r.action, r.match, r.others])).toEqual([['skip', null, []], ['create', null, []]]);
    expect(await ok(send(newImport(), people, file))).toMatchObject({ created: 1, skipped: 1, problems: [{ row: 0, message: 'This was removed from the graph on request' }] });
    expect((await find('person', `Secret ${tag}`)).map((id) => id.split(':')[0]).sort()).toEqual(['local', 'rbx']);
  });

  it('shows a large import as one event with its first changes', async () => {
    const id = newImport();
    await ok(send(id, { ...spec, mapping: [{ to: 'name' }, spec.mapping[3]] }, Array.from({ length: 120 }, (_, i) => [`Bulk ${i} ${tag}`, `Bulk style ${tag}`])));
    const [bulk] = await find(style, `Bulk style ${tag}`);
    const { events } = await ok(t.get(`/v0/entities/${bulk}/history`));
    expect(events.map((e: any) => [e.id, e.changes.length, e.total])).toEqual([[id, 50, 121]]);
  });
});
