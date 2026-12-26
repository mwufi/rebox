import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it } from 'vitest';
import { createTestDb, DB_NAME } from './global-setup.js';
import { ADMIN, nameClaim, ref, setupApp } from './helpers.js';

/** docs/TEMPLATES.md, "Install" and "Export". */
const contracts = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'contracts', 'templates');
const read = (file: string) => JSON.parse(readFileSync(join(contracts, file), 'utf8'));
const { steps } = read('install.json') as { steps: { name: string; request: [string, string, any?]; status: number; body: unknown }[] };

const admin = { authorization: `Bearer ${ADMIN}` };
const one = setupApp({ urls: createTestDb(`${DB_NAME}_install_one`) });
const two = setupApp({ urls: createTestDb(`${DB_NAME}_install_two`) });
type Graph = typeof one;

/** A graph that has just picked a starter template. A test database is seeded with more. */
async function start(t: Graph, id = 'blank') {
  for (const table of ['question_template', 'entity', 'kind', 'template']) await t.owner.unsafe(`delete from ${table}`);
  // Those of lists, saved views and followed graphs are on every graph.
  await t.owner`delete from predicate where not subject_kinds <@ '{list,graph,view}'`;
  t.reset();
  expect((await t.post('/v0/admin/template', { id }, admin)).status).toBe(200);
}
beforeEach(async () => {
  await start(one);
  await start(two);
});

function changed(raw: any, at: string, value: unknown) {
  const keys = at.split('.');
  const last = keys.pop()!;
  keys.reduce((v, k) => v[k], raw)[last] = value;
  return raw;
}
const ventures = () => read('core/ventures.json');
const preview = (t: Graph, template: unknown, headers: Record<string, string> = admin) => t.post('/v0/admin/question-templates/preview', { template }, headers);
const apply = (t: Graph, template: unknown, basis: string, headers: Record<string, string> = admin) => t.post('/v0/admin/question-templates', { template, basis }, headers);
async function install(t: Graph, template: unknown) {
  const p = await preview(t, template);
  expect(p.status, JSON.stringify(p.body)).toBe(200);
  const r = await apply(t, template, p.body.basis);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.state;
}
const exported = async (t: Graph, id: string) => (await t.get(`/v0/question-templates/${id}`)).body;
const listed = async (t: Graph) => (await t.get('/v0/questions')).body.templates;
async function fill(t: Graph, template: string, question: string, values: Record<string, unknown>) {
  const { revision } = (await listed(t)).find((x: any) => x.id === template).questions.find((q: any) => q.id === question);
  return t.post('/v0/questions/fill', { template, question, revision, values });
}
/** Everything an installation could have touched. */
const state = (t: Graph) =>
  Promise.all(['predicate', 'kind', 'question_template', 'graph_setting', 'template', 'crm_pipeline', 'entity', 'claim', 'layer'].map((table) => t.owner.unsafe(`select to_jsonb(x) as row from ${table} x order by to_jsonb(x)::text`)));

describe('the documented requests', () => {
  it('are answered as documented', async () => {
    const seen: Record<string, string> = {};
    for (const s of steps) {
      const [method, path, given] = JSON.parse(JSON.stringify(s.request).replace(/\{(basis|revision)\}/g, (_, k) => seen[k] ?? ''));
      const { file, set } = given?.template ?? {};
      const body = file ? { ...given, template: set ? changed(read(`core/${file}`), set.at, set.value) : read(`core/${file}`) } : given;
      const r = method === 'GET' ? await one.get(path) : await one.post(path, body, admin);
      if (r.body.basis) seen.basis = r.body.basis;
      if (r.body.preview) seen.other = r.body.preview.basis;
      if (r.body.templates) seen.revision = r.body.templates[0].questions[0].revision;
      const want = JSON.parse(JSON.stringify(s.body).replace(/\{(basis|revision|other)\}/g, (_, k) => seen[k] ?? ''));
      expect([s.name, r.status, r.body]).toEqual([s.name, s.status, want]);
    }
  });
});

describe('installing', () => {
  it('adds new words and questions to a running server, and an answer comes back', async () => {
    await one.get('/v0/predicates');
    expect(await install(one, ventures())).toBe('new');
    const link = (from: string, to: string) => ({ subject: ref(from), predicate: 'backed_by', object: ref(to), source_ref: `${from}|${to}` });
    const [bracken, linden, juniper] = ['rbx:startup:bracken', 'rbx:startup:linden', 'rbx:backer:juniper-seed'];
    const written = await one.write('public/install', [nameClaim(bracken, 'Bracken'), nameClaim(linden, 'Linden'), nameClaim(juniper, 'Juniper Seed'), link(bracken, juniper), link(linden, juniper)]);
    expect(written.status, JSON.stringify(written.body)).toBe(200);
    const { request } = (await fill(one, 'ventures', 'shared_backers', { left: bracken, right: linden })).body;
    const answer = await one.post('/v0/graph', request);
    expect(answer.body.results.map((r: any) => r.entity.name)).toEqual(['Juniper Seed']);
  });

  it('twice changes nothing, whatever preview it names', async () => {
    await install(one, ventures());
    const before = await state(one);
    expect((await preview(one, ventures())).body).toMatchObject({ state: 'installed', removes: [] });
    expect((await apply(one, ventures(), 'none')).body).toEqual({ state: 'installed' });
    expect(await state(one)).toEqual(before);
  });

  it('is refused, and leaves the graph as it was, without a preview of this very change', async () => {
    const { basis } = (await preview(one, ventures())).body;
    // Somebody else installs another version in between.
    const other = changed(ventures(), 'questions.0.title', 'Who backs both?');
    await install(one, other);
    const before = await state(one);
    const r = await apply(one, ventures(), basis);
    expect([r.status, r.body.error, r.body.preview.state]).toEqual([409, 'stale_preview', 'changed']);
    expect(await state(one)).toEqual(before);
    expect((await apply(one, ventures(), r.body.preview.basis)).body).toEqual({ state: 'changed' });
  });

  it('notices words that arrived after the preview', async () => {
    const { basis } = (await preview(one, ventures())).body;
    await one.post('/v0/admin/kinds', { id: 'startup', one: 'Venture', many: 'Ventures' }, admin);
    const r = await apply(one, ventures(), basis);
    expect([r.status, r.body.preview.kinds]).toEqual([409, { adds: [{ id: 'backer', one: 'Backer', many: 'Backers' }], has: ['startup'] }]);
    await apply(one, ventures(), r.body.preview.basis);
    // What it is called here stays.
    expect((await exported(one, 'ventures')).vocabulary.kinds).toContainEqual({ id: 'startup', one: 'Venture', many: 'Ventures' });
  });

  it('refuses a field of another type and saves nothing of the file', async () => {
    const field = (value_type: string) => ({ id: 'founded_on', subject_kinds: ['topic'], object_kind: null, cardinality: 'one', meta: { label: 'Founded', value_type } });
    await one.post('/v0/admin/predicates', { predicates: [field('date')] }, admin);
    const { basis } = (await preview(one, ventures())).body;
    const before = await state(one);
    const raw = ventures();
    raw.vocabulary.predicates.push({ ...field('text'), subject_kinds: ['startup'] });
    for (const r of [await preview(one, raw), await apply(one, raw, basis)]) {
      expect([r.status, r.body.error, r.body.issues]).toEqual([400, 'invalid_template', [{ path: 'vocabulary.predicates.1', message: 'founded_on is of type date here' }]]);
    }
    expect(await state(one)).toEqual(before);
  });

  it('keeps the labels, access, rules, pipelines and records a graph has', async () => {
    await start(one, 'venture');
    await one.post('/v0/admin/predicates', { predicates: [{ id: 'worked_at', subject_kinds: ['person'], object_kind: 'company', cardinality: 'many', meta: { label: 'Employed by', filterable: true, props: { title: 'text' } } }] }, admin);
    await one.write('public/install', [nameClaim('rbx:person:ada', 'Ada')]);
    const [predicates, , , ...rest] = await state(one);
    const raw = read('core/founders.json');
    raw.vocabulary = { kinds: [{ id: 'person', one: 'Human', many: 'Humans' }], predicates: [{ id: 'worked_at', subject_kinds: ['person'], object_kind: 'company', cardinality: 'many', meta: { label: 'Works at' } }] };
    raw.vocabulary.kinds.push({ id: 'company', one: 'Firm', many: 'Firms' });
    expect((await preview(one, raw)).body).toMatchObject({ kinds: { adds: [], has: ['person', 'company'] }, fields: { adds: [], widens: [], has: ['worked_at'] } });
    expect(await install(one, raw)).toBe('new');
    const [after, , , ...restAfter] = await state(one);
    expect(after).toEqual(predicates);
    expect(restAfter).toEqual(rest);
  });

  it('replaces the whole of the last version, and leaves saved answers alone', async () => {
    const raw = ventures();
    raw.questions.push({ ...structuredClone(raw.questions[0]), id: 'again', title: 'Again' });
    await install(one, raw);
    const { token } = (await one.post('/v0/admin/users', { id: 'ada', role: 'owner' }, admin)).body;
    const ada = { authorization: `Bearer ${token}` };
    const { block } = (await fill(one, 'ventures', 'again', { left: 'rbx:startup:bracken', right: 'rbx:startup:linden' })).body;
    const view = await one.post('/v0/views', { space: 'me', name: 'Backers', blocks: [block] }, ada);
    expect(view.status, JSON.stringify(view.body)).toBe(201);
    const saved = (await one.get(`/v0/views/${view.body.id}`, ada)).body;
    const [kept] = (await listed(one))[0].questions;

    const p = (await preview(one, ventures())).body;
    expect(p).toMatchObject({ state: 'changed', questions: [{ id: 'shared_backers', state: 'same' }], removes: [{ id: 'again', title: 'Again' }] });
    expect((await apply(one, ventures(), p.basis)).body).toEqual({ state: 'changed' });
    const [now] = await listed(one);
    // A question that did not change keeps its revision.
    expect(now.questions).toEqual([kept]);
    expect((await one.get(`/v0/views/${view.body.id}`, ada)).body).toEqual(saved);
    expect((await one.post('/v0/graph', block.question, ada)).body.error).toBe('not_found');
  });

  it('happens once when two people install at the same moment', async () => {
    const { basis } = (await preview(one, ventures())).body;
    const done = await Promise.all([1, 2, 3].map(() => apply(one, ventures(), basis)));
    expect(done.map((r) => r.body.state).sort()).toEqual(['installed', 'installed', 'new']);
  });

  it('is for stewards and owners, and tells others nothing', async () => {
    for (const role of ['member', 'editor', 'steward']) {
      const { token } = (await one.post('/v0/admin/users', { id: `i-${role}`, role }, admin)).body;
      const headers = { authorization: `Bearer ${token}` };
      const seen = [(await preview(one, { nonsense: 1 }, headers)).status, (await apply(one, ventures(), 'x', headers)).status];
      expect([role, ...seen]).toEqual([role, ...(role === 'steward' ? [400, 409] : [403, 403])]);
    }
    expect((await one.post('/v0/admin/question-templates', { template: ventures(), basis: 'x' })).status).toBe(401);
    expect(await listed(one)).toEqual([]);
  });

  it('needs a graph with a vocabulary, and text that can be stored', async () => {
    const r = await preview(one, changed(ventures(), 'questions.0.title', 'a\0b'));
    expect(r.body.issues).toEqual([{ path: 'questions.0.title', message: 'has a character that cannot be stored' }]);
    expect((await one.post('/v0/admin/question-templates/preview', {}, admin)).status).toBe(400);
    await one.owner`delete from predicate`;
    one.reset();
    expect((await preview(one, ventures())).body.error).toBe('needs_template');
  });
});

describe('an installed question', () => {
  it('stays listed, with the reason, when the words it needs have changed', async () => {
    await install(one, ventures());
    await one.post('/v0/admin/predicates', { predicates: [{ id: 'backed_by', subject_kinds: ['topic'], object_kind: 'backer', cardinality: 'many' }] }, admin);
    const [{ questions }] = await listed(one);
    expect(questions[0].issues).toEqual([{ path: 'question.predicates.0', message: expect.stringContaining('backed_by') }]);
    const r = await fill(one, 'ventures', 'shared_backers', { left: 'rbx:startup:bracken', right: 'rbx:startup:linden' });
    expect([r.status, r.body.error]).toEqual([400, 'invalid_values']);
  });
});

describe('an exported file', () => {
  /** What it takes to install each file of core/. */
  const CASES = [['ventures', 'blank'], ['literature', 'blank'], ['founders', 'venture'], ['works', 'books']] as const;

  it.each(CASES)('%s works on a Blank graph and comes back the same', async (file, base) => {
    await start(one, base);
    const raw = read(`core/${file}.json`);
    await install(one, raw);
    const out = await exported(one, raw.id);
    expect(out.questions).toEqual(raw.questions);
    // It is the same template to the graph it came from.
    expect((await preview(one, out)).body.state).toBe('installed');

    expect(await install(two, out)).toBe('new');
    expect(JSON.stringify(await exported(two, raw.id))).toBe(JSON.stringify(out));
    expect((await listed(two))[0].questions).toEqual((await listed(one))[0].questions);
  });

  it('names the kinds of a starter template as the explorer does', async () => {
    await start(one, 'venture');
    await install(one, read('core/founders.json'));
    const { kinds } = (await exported(one, 'founder_search')).vocabulary;
    expect(kinds).toContainEqual({ id: 'person', one: 'Person', many: 'People' });
    expect(kinds).toContainEqual({ id: 'company', one: 'Company', many: 'Companies' });
  });

  it('holds nothing but words and questions', async () => {
    await one.post('/v0/admin/kinds', { id: 'secretkind', one: 'Secret', many: 'Secrets' }, admin);
    const raw = ventures();
    raw.vocabulary.predicates.push({ id: 'description', subject_kinds: ['startup'], object_kind: null, cardinality: 'one' });
    await install(one, raw);
    await one.write('public/install', [nameClaim('rbx:startup:bracken', 'Bracken')]);
    const out = await exported(one, 'ventures');
    expect(Object.keys(out)).toEqual(['version', 'id', 'name', 'description', 'vocabulary', 'questions']);
    // `description` is on every kind here; the file names only its own.
    expect(out.vocabulary.predicates.find((p: any) => p.id === 'description').subject_kinds).toEqual(['backer', 'startup']);
    expect(JSON.stringify(out)).not.toMatch(/secret|topic|Bracken|rbx:|local:|admin/i);
  });

  it('answers on the other graph about the entries there', async () => {
    await install(one, ventures());
    await install(two, await exported(one, 'ventures'));
    const link = (from: string) => ({ subject: ref(from), predicate: 'backed_by', object: ref('rbx:backer:b9'), source_ref: from });
    const written = await two.write('public/install', [nameClaim('rbx:startup:s7', 'Heron'), nameClaim('rbx:startup:s8', 'Wren'), nameClaim('rbx:backer:b9', 'Tern Capital'), link('rbx:startup:s7'), link('rbx:startup:s8')]);
    expect(written.status, JSON.stringify(written.body)).toBe(200);
    const { request } = (await fill(two, 'ventures', 'shared_backers', { left: 'rbx:startup:s7', right: 'rbx:startup:s8' })).body;
    expect((await two.post('/v0/graph', request)).body.results.map((r: any) => r.entity.name)).toEqual(['Tern Capital']);
  });
});
