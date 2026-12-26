import { beforeAll, describe, expect, it } from 'vitest';
import type { GraphRole } from '../src/auth.js';
import { normalizeKey } from '../src/crm/entries.js';
import { inOtherCurrency, parseDate, parseNumber } from '../src/crm/values.js';
import { ADMIN, nameClaim, ref, setupApp, uid } from './helpers.js';

const t = setupApp({ env: 'prod' });
const admin = { authorization: `Bearer ${ADMIN}` };
const tag = `${process.pid}i`;
const T = '/v0/crm/team';
let lead: Record<string, string>;
let editor: Record<string, string>;
const leadId = `lead_${tag}`;

async function sign(id: string, name: string, role: GraphRole) {
  return { authorization: `Bearer ${(await t.post('/v0/admin/users', { id, name, role }, admin)).body.token}` };
}
async function ok(r: Promise<{ status: number; body: any }>): Promise<any> {
  const { status, body } = await r;
  expect([status < 300, body]).toEqual([true, body]);
  return body;
}
beforeAll(async () => {
  lead = await sign(leadId, `Lead ${tag}`, 'steward');
  editor = await sign(`editor_${tag}`, 'Editor', 'editor');
});

const start = (spec: object, who = lead) => ok(t.post(`${T}/imports`, spec, who));
const send = (id: string, rows: string[][], more: object = {}, who = lead) => ok(t.post(`${T}/imports/${id}/rows`, { offset: 0, rows, ...more }, who));
const undo = (id: string, who = lead) => ok(t.post(`${T}/imports/${id}/undo`, {}, who));
const settings = () => ok(t.get(T, lead));
const panel = (id: string) => ok(t.get(`${T}/entries/${id}`, lead));
const counts = async () => {
  const tables = ['crm_record', 'crm_card', 'crm_value', 'crm_note', 'crm_note_entry', 'crm_field', 'claim', 'entity'];
  const rows = await Promise.all(tables.map((n) => t.owner`select count(*)::int as n from ${t.owner(n)}`));
  return Object.fromEntries(tables.map((n, i) => [n, rows[i]![0]!.n]));
};

describe('reading cells', () => {
  it('numbers', () => {
    const cases: [string, number | null][] = [
      ['$1,250.50', 1250.5], ['1.2M', 1_200_000], ['€3.5bn', 3.5e9], ['(300)', -300], ['12%', 12], ['-4', -4], ['USD 40k', 40_000], ['1 000 000', 1e6],
      ['.5', 0.5], ['', null], ['n/a', null], ['1.2.3', null], ['12 people', null],
    ];
    for (const [raw, n] of cases) expect([raw, parseNumber(raw)]).toEqual([raw, n]);
  });
  it('amounts in another currency', () => {
    const cases: [string, string, boolean][] = [
      ['$3M', 'USD', false], ['3M', 'USD', false], ['3bn', 'USD', false], ['US$3M', 'USD', false], ['usd 40k', 'USD', false], ['40k USD', 'USD', false], ['€3M', 'EUR', false], ['¥300', 'JPY', false], ['Rs 500', 'INR', false], ['$3M', 'CAD', false],
      ['€3M', 'USD', true], ['(€300)', 'USD', true], ['3M EUR', 'USD', true], ['EUR 3M', 'USD', true], ['CA$3M', 'USD', true], ['$3M', 'EUR', true], ['£5', 'EUR', true],
    ];
    for (const [raw, currency, other] of cases) expect([raw, currency, inOtherCurrency(raw, currency)]).toEqual([raw, currency, other]);
  });
  it('dates', () => {
    expect(parseDate('2026-01-31T10:00:00Z')).toBe('2026-01-31');
    expect(parseDate('3/4/2026')).toBe('2026-03-04');
    expect(parseDate('3/4/2026', 'dmy')).toBe('2026-04-03');
    expect(parseDate('Mar 14, 2026')).toBe('2026-03-14');
    expect(parseDate('14 March 2026')).toBe('2026-03-14');
    for (const bad of ['31/02/2026', '2026-02-30', 'soon', '']) expect([bad, parseDate(bad)]).toEqual([bad, null]);
  });
  it('LinkedIn addresses', async () => {
    const vocab = { predicates: new Map([['linkedin', { id: 'linkedin', subject_kinds: ['person'], meta: { identity: true, normalize: 'linkedin' } }]]) } as never;
    const read = (raw: string) => normalizeKey(vocab, 'person', 'linkedin', raw)?.value ?? null;
    for (const raw of ['linkedin.com/in/Dana-Li/', 'https://uk.linkedin.com/in/dana-li?trk=x', 'http://www.linkedin.com/in/dana-li/details/experience']) expect(read(raw)).toBe('https://linkedin.com/in/dana-li');
    expect(read('dana-li')).toBeNull();
  });
});

describe('importing companies onto a pipeline', () => {
  it('previews, imports, repeats safely and undoes completely', async () => {
    const pipe = await ok(t.post(`${T}/pipelines`, { name: `Import ${tag}`, kind: 'company' }, lead));
    const known = uid('company');
    const byName = uid('company');
    await t.write('public/test', [nameClaim(known, `Known ${tag}`), { subject: ref(known), predicate: 'domain', value: `known${tag}.com`, source_ref: 'd' }, nameClaim(byName, `Samename ${tag}`)]);
    const before = await counts();
    const spec = {
      kind: 'company',
      pipeline_id: pipe.id,
      mapping: [{ to: 'name' }, { to: 'fact', predicate: 'domain' }, { to: 'stage' }, { to: 'value' }, { to: 'owner' }, { to: 'new_field', name: `Tags ${tag}`, type: 'multi_select' }, { to: 'note' }, null],
    };
    const rows = [
      ['Known Co', `https://known${tag}.com/`, 'in\nprogress', '$2M', `lead ${tag}`, 'A\0I;\r\nBio', 'Met at demo day', 'skip me'],
      [`New ${tag}`, `new${tag}.com`, 'Nope', 'lots', 'Nobody', 'AI\u0007', '', ''],
      [`New again ${tag}`, `www.new${tag}.com`, '', '', '', '', '', ''],
      [`Samename ${tag}`, '', '', '', '', '', '', ''],
      ['', '', 'To do', '1', '', '', '', ''],
      [`'=cmd ${tag}`, '', '', '', '', '', '', ''],
    ];
    const p = await ok(t.post(`${T}/imports/preview`, { ...spec, rows }, lead));
    expect(p.rows.map((r: any) => r.action)).toEqual(['update', 'create', 'create', 'create', 'skip', 'create']);
    expect(p.rows[0]).toMatchObject({ key: known, match: { by: 'key', entity: { id: known, name: `Known ${tag}` } } });
    expect(p.rows[1].key).toBe(p.rows[2].key);
    expect(p.rows[1].problems).toHaveLength(3);
    expect(p.rows[3].others.map((e: any) => e.id)).toEqual([byName]);
    expect(await counts()).toEqual(before);

    const imp = await start({ ...spec, filename: 'deals.csv' });
    const first = await send(imp.id, rows, { decisions: { 3: byName } });
    expect(first).toMatchObject({ created: 2, updated: 3, skipped: 1 });
    expect(first.problems.filter((x: any) => x.row === 1)).toHaveLength(3);
    const after = await counts();
    await send(imp.id, rows, { decisions: { 3: byName } });
    expect(await counts()).toEqual(after);

    const s = await settings();
    const tags = s.fields.find((f: any) => f.name === `Tags ${tag}`);
    expect(tags.options.map((o: any) => o.label)).toEqual(['AI', 'Bio']);
    const one = await panel(known);
    expect(one).toMatchObject({ values: { [tags.id]: tags.options.map((o: any) => o.id) }, last_touch: null });
    expect(one.notes.map((n: any) => n.body)).toEqual(['Met at demo day']);
    expect(one.cards).toHaveLength(1);
    expect(one.cards[0]).toMatchObject({ value: 2_000_000, owner: leadId, stage_id: pipe.stages[1].id });
    const { cards } = await ok(t.get(`${T}/pipelines/${pipe.id}/cards`, lead));
    expect(cards.map((c: any) => c.entity.name).sort()).toEqual([`=cmd ${tag}`, `Known ${tag}`, `New ${tag}`, `Samename ${tag}`].sort());

    const done = await ok(t.post(`${T}/imports/${imp.id}/finish`, {}, lead));
    expect(done).toMatchObject({ status: 'done', filename: 'deals.csv', kind: 'company' });
    expect((await t.post(`${T}/imports/${imp.id}/rows`, { offset: 0, rows }, lead)).status).toBe(409);
    expect((await t.post(`${T}/imports/${imp.id}/undo`, {}, editor)).status).toBe(403);
    expect(await undo(imp.id)).toMatchObject({ status: 'undone', kept: 0 });
    expect(await counts()).toEqual(before);
    expect((await t.post(`${T}/imports/${imp.id}/undo`, {}, lead)).status).toBe(409);
  });

  it('puts replaced values back, and keeps entries people have worked on since', async () => {
    const field = await ok(t.post(`${T}/fields`, { kind: 'company', name: `Tier ${tag}`, type: 'text' }, lead));
    const had = (await ok(t.post(`${T}/entries`, { kind: 'company', name: 'Had', keys: { domain: `had${tag}.com` }, values: { [field.id]: 'old' } }, lead))).id;
    const spec = { kind: 'company', mapping: [{ to: 'name' }, { to: 'fact', predicate: 'domain' }, { to: 'field', field: field.id }] };
    const rows = [['Had', `had${tag}.com`, 'new'], ['Fresh', `fresh${tag}.com`, 'x'], ['Untouched', `untouched${tag}.com`, 'y']];

    const gentle = await start(spec, editor);
    await send(gentle.id, rows.slice(0, 1), {}, editor);
    expect((await panel(had)).values[field.id]).toBe('old');

    const imp = await start({ ...spec, options: { overwrite: true } });
    await send(imp.id, rows);
    expect((await panel(had)).values[field.id]).toBe('new');
    const q = await ok(t.post('/v0/query', { find: 'company', where: [{ crm: { field: field.id, in: ['x'] } }] }, lead));
    const fresh = q.results[0].id;
    await ok(t.post(`${T}/notes`, { body: 'Great call', entries: [fresh] }, editor));
    expect(await undo(imp.id)).toMatchObject({ kept: 1 });
    expect((await panel(had)).values[field.id]).toBe('old');
    expect(await panel(fresh)).toMatchObject({ in_space: true, values: {} });
  });
});

describe('importing onto cards that exist', () => {
  it('fills what is empty, or uses the file, and undo puts it back', async () => {
    const pipe = await ok(t.post(`${T}/pipelines`, { name: `Fill ${tag}`, kind: 'company' }, lead));
    const [todo, doing] = pipe.stages;
    const add = async (name: string, card: object) => {
      const { id } = await ok(t.post(`${T}/entries`, { kind: 'company', name, keys: { domain: `${name}${tag}.com` } }, lead));
      return ok(t.post(`${T}/pipelines/${pipe.id}/cards`, { entity: id, ...card }, lead));
    };
    const cards = [await add('blank', { owner: null }), await add('full', { value: 5 })];
    const look = async () => {
      const { cards: now } = await ok(t.get(`${T}/pipelines/${pipe.id}/cards`, lead));
      return cards.map((c) => now.find((x: any) => x.id === c.id)).map((c: any) => [c.stage_id, c.value, c.owner, c.stage_since]);
    };
    const was = await look();
    const editorId = `editor_${tag}`;
    const spec = { kind: 'company', pipeline_id: pipe.id, mapping: [{ to: 'fact', predicate: 'domain' }, { to: 'stage' }, { to: 'value' }, { to: 'owner' }] };
    const rows = [[`blank${tag}.com`, '', '', ''], [`blank${tag}.com`, 'in progress', '$2M', editorId], [`full${tag}.com`, 'in progress', '9', editorId]];

    const gentle = await start(spec);
    await send(gentle.id, rows);
    expect(await look()).toEqual([[todo.id, 2_000_000, editorId, was[0]![3]], was[1]]);
    await undo(gentle.id);
    expect(await look()).toEqual(was);

    const bold = await start({ ...spec, options: { overwrite: true } });
    await send(bold.id, rows);
    await send(bold.id, rows);
    expect((await look()).map((c) => c.slice(0, 3))).toEqual([[doing.id, 2_000_000, editorId], [doing.id, 9, editorId]]);
    await ok(t.patch(`${T}/cards`, { ids: [cards[1].id], patch: { value: 7 } }, lead));
    await undo(bold.id);
    expect(await look()).toEqual([was[0], [todo.id, 7, leadId, was[1]![3]]]);
  });

  it('leaves out amounts in another currency and says so', async () => {
    const pipe = await ok(t.post(`${T}/pipelines`, { name: `Euro ${tag}`, kind: 'company' }, lead));
    const spec = { kind: 'company', pipeline_id: pipe.id, mapping: [{ to: 'name' }, { to: 'value' }, { to: 'new_field', name: `Raised ${tag}`, type: 'currency' }] };
    const rows = [[`Euro ${tag}`, '€3M', '2M EUR'], [`Dollar ${tag}`, '$3M', '2M']];
    const wrong = ['Value: "€3M" is not in USD', `Raised ${tag}: "2M EUR" is not in USD`];
    expect((await ok(t.post(`${T}/imports/preview`, { ...spec, rows }, lead))).rows.map((r: any) => r.problems)).toEqual([wrong, []]);
    const imp = await start(spec);
    expect((await send(imp.id, rows)).problems.map((p: any) => p.message)).toEqual(wrong);
    expect((await ok(t.get(`${T}/pipelines/${pipe.id}/cards`, lead))).cards.map((c: any) => c.value).sort()).toEqual([3_000_000, null]);
    await undo(imp.id);
  });

  it('takes only listed values for a graph field that has a list', async () => {
    const id = `phase_${tag}`;
    await ok(t.post('/v0/admin/predicates', { predicates: [{ id, subject_kinds: ['company'], object_kind: null, cardinality: 'one', meta: { label: 'Phase', options: ['Seed', 'Growth'] } }] }, admin));
    const spec = { kind: 'company', mapping: [{ to: 'name' }, { to: 'fact', predicate: id }] };
    const rows = [[`Listed ${tag}`, 'growth'], [`Unlisted ${tag}`, 'Teenage']];
    const wrong = 'Phase: "Teenage" is not one of its choices';
    expect((await ok(t.post(`${T}/imports/preview`, { ...spec, rows }, lead))).rows.map((r: any) => r.problems)).toEqual([[], [wrong]]);
    const imp = await start(spec);
    expect((await send(imp.id, rows)).problems.map((p: any) => p.message)).toEqual([wrong]);
    expect((await t.owner`select value from claim where predicate = ${id}`).map((c) => c.value)).toEqual(['Growth']);
    await undo(imp.id);
  });

  it('puts an owner it gave an entry back', async () => {
    const { id } = await ok(t.post(`${T}/entries`, { kind: 'company', name: 'Owned', keys: { domain: `owned${tag}.com` }, owner: leadId }, lead));
    const imp = await start({ kind: 'company', mapping: [{ to: 'fact', predicate: 'domain' }, { to: 'owner' }], options: { overwrite: true } });
    await send(imp.id, [[`owned${tag}.com`, `editor_${tag}`]]);
    expect((await panel(id)).owner).toBe(`editor_${tag}`);
    await undo(imp.id);
    expect((await panel(id)).owner).toBe(leadId);
  });
});

describe('importing people', () => {
  it('links them to their companies and matches names only when asked', async () => {
    const mapping = [{ to: 'first_name' }, { to: 'last_name' }, { to: 'fact', predicate: 'email' }, { to: 'link', predicate: 'worked_at', by: 'name' }, { to: 'link_prop', predicate: 'worked_at', prop: 'title' }];
    const rows = [
      ['Ada', `L${tag}`, `ada${tag}@acme.test`, `Acme ${tag}`, 'CEO'],
      ['Bo', `L${tag}`, '', `acme ${tag}`, 'CTO'],
    ];
    const imp = await start({ kind: 'person', mapping });
    expect(await send(imp.id, rows)).toMatchObject({ created: 2, updated: 0 });
    const acme = await ok(t.post('/v0/query', { find: 'company', where: [{ name: `Acme ${tag}` }] }, editor));
    expect(acme.results).toHaveLength(1);
    const staff = await ok(t.post('/v0/query', { find: 'person', where: [{ edge: { predicate: 'worked_at', to: acme.results[0].id } }] }, editor));
    expect(staff.results.map((r: any) => r.name).sort()).toEqual([`Ada L${tag}`, `Bo L${tag}`]);
    expect(JSON.stringify((await t.post('/v0/query', { find: 'company', where: [{ name: `Acme ${tag}` }] })).body)).not.toContain('local:');

    const again = async (match_names: boolean) => (await ok(t.post(`${T}/imports/preview`, { kind: 'person', mapping, rows, options: { match_names } }, lead))).rows.map((r: any) => r.action);
    expect(await again(false)).toEqual(['update', 'create']);
    expect(await again(true)).toEqual(['update', 'update']);
  });

  it('leaves out a person taken off the graph on request, and imports the rest of the file', async () => {
    const owner = await sign(`owner_${tag}`, 'Owner', 'owner');
    const gone = uid('person');
    await t.write('public/test', [nameClaim(gone, 'Asked To Go'), { subject: ref(gone), predicate: 'x_handle', value: `gone${process.pid}`, source_ref: gone }]);
    await ok(t.post(`/v0/entities/${gone}/remove`, { reason: 'asked' }, owner));
    const spec = { kind: 'person', mapping: [{ to: 'name' }, { to: 'fact', predicate: 'x_handle' }] };
    const rows = [['Asked To Go', `@gone${process.pid}`], [`Still Here ${tag}`, `@here${process.pid}`]];
    const { rows: seen } = await ok(t.post(`${T}/imports/preview`, { ...spec, rows }, lead));
    expect(seen.map((r: { action: string }) => r.action)).toEqual(['skip', 'create']);
    const { id } = await start(spec);
    expect(await send(id, rows)).toMatchObject({ created: 1, skipped: 1, problems: [{ row: 0, message: 'This was removed from the graph on request' }] });
  });

  it('refuses a mapping that cannot say who a row is about', async () => {
    const say = async (body: object) => (await t.post(`${T}/imports`, body, lead)).body.details[0].message;
    expect(await say({ kind: 'person', mapping: [{ to: 'note' }] })).toContain('match one column to a name');
    expect(await say({ kind: 'person', mapping: [{ to: 'name' }, { to: 'stage' }] })).toContain('need a pipeline');
    expect(await say({ kind: 'person', mapping: [{ to: 'name' }, { to: 'fact', predicate: 'domain' }] })).toContain('not a field of person');
  });
});

describe('export', () => {
  it('round-trips through CSV and guards against formulas', async () => {
    const field = await ok(t.post(`${T}/fields`, { kind: 'launch', name: 'Verdict', type: 'select', options: [{ label: 'Good, "very"' }] }, lead));
    await ok(t.post(`${T}/entries`, { kind: 'launch', name: `=HYPERLINK("x") ${tag}`, keys: { url: `https://l${tag}.test/a` }, owner: leadId, values: { [field.id]: 'Good, "very"' } }, lead));
    const r = await t.get(`${T}/export.csv?kind=launch`, lead);
    expect(r.headers.get('content-type')).toContain('text/csv');
    expect(r.headers.get('content-disposition')).toContain('launch.csv');
    const [head, line] = String(r.body).replace('\uFEFF', '').split('\r\n');
    expect(head).toBe('Name,URL,Owner,Verdict,Last touch,Added,Rebox id');
    expect(line).toContain(`"'=HYPERLINK(""x"") ${tag}",https://l${tag}.test/a,Lead ${tag},"Good, ""very""",,`);
    expect((await t.get(`${T}/export.csv`, lead)).status).toBe(400);
  });
  it('gives everything as JSON', async () => {
    const all = await ok(t.get(`${T}/export.json`, editor));
    expect(all.rebox_crm).toBe(1);
    expect(all.entries.length).toBeGreaterThan(0);
    expect(all.facts.every((f: any) => typeof f.subject === 'string')).toBe(true);
    expect(JSON.stringify(all)).not.toContain('token');
  });
});

it('holds a row with conflicting person identifiers until an explicit choice', async () => {
  const first = uid('person'), second = uid('person');
  const x = `alex${tag}`, git = `other${tag}`;
  await t.write('public/test', [
    nameClaim(first, 'Alex First'), nameClaim(second, 'Alex Second'),
    { subject: ref(first), predicate: 'x_handle', value: x, source_ref: 'x' },
    { subject: ref(second), predicate: 'github', value: git, source_ref: 'git' },
  ]);
  const spec = { kind: 'person', mapping: [{ to: 'name' }, { to: 'fact', predicate: 'x_handle' }, { to: 'fact', predicate: 'github' }] };
  const rows = [['Alex', x, git]];
  const p = await ok(t.post(`${T}/imports/preview`, { ...spec, rows }, lead));
  expect(p.rows[0]).toMatchObject({ action: 'skip', conflict: true, match: null });
  expect(p.rows[0].others).toHaveLength(2);
  const held = await send((await start(spec)).id, rows);
  expect(held).toMatchObject({ created: 0, updated: 0, skipped: 1 });
  expect(held.problems[0].message).toContain('Identifiers disagree');
  const done = await send((await start(spec)).id, rows, { decisions: { '0': second } });
  expect(done).toMatchObject({ created: 0, updated: 1, skipped: 0 });
});
