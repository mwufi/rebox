import { describe, expect, it } from 'vitest';
import { ADMIN, INGEST, setupApp } from './helpers.js';

const t = setupApp();
const admin = { authorization: `Bearer ${ADMIN}` };
const tag = `v${process.pid}`;
const wrote = `wrote_${tag}`;
const isbn = `isbn_${tag}`;

const books = [
  { id: 'name', subject_kinds: ['person', 'company', 'launch', 'event', 'place', 'book'], object_kind: null, cardinality: 'one', meta: { label: 'Name', value_type: 'text', filterable: true } },
  { id: wrote, subject_kinds: ['person'], object_kind: 'book', cardinality: 'many', meta: { label: 'Wrote', props: { role: 'text' } } },
  { id: isbn, subject_kinds: ['book'], object_kind: null, cardinality: 'many', meta: { label: 'ISBN', value_type: 'text', identity: true, normalize: 'exact' } },
];

describe('POST /v0/admin/predicates', () => {
  it('needs the admin token', async () => {
    expect((await t.post('/v0/admin/predicates', { predicates: books })).status).toBe(401);
    expect((await t.post('/v0/admin/predicates', { predicates: books }, { authorization: `Bearer ${INGEST}` })).status).toBe(403);
  });

  it('adds a kind and its predicates, and the write door accepts them at once', async () => {
    const r = await t.post('/v0/admin/predicates', { predicates: books }, admin);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ created: 2, updated: 1 });

    expect((await t.get('/v0/server')).body.kinds).toContain('book');
    const listed = (await t.get('/v0/predicates')).body.find((p: any) => p.id === wrote);
    expect(listed).toEqual({ id: wrote, subject_kinds: ['person'], object_kind: 'book', cardinality: 'many', meta: { label: 'Wrote', props: { role: 'text' } } });

    const author = `rbx:person:author${tag}`;
    const book = `rbx:book:book${tag}`;
    const w = await t.write('public/test', [
      { subject: { mint: { id: author, kind: 'person' } }, predicate: 'name', value: 'Ursula Vance', source_ref: 'a' },
      { subject: { mint: { id: book, kind: 'book' } }, predicate: 'name', value: 'The Long Orbit', source_ref: 'b' },
      { subject: { id: book }, predicate: isbn, value: '9780000000002', source_ref: 'b' },
      { subject: { id: author }, predicate: wrote, object: { id: book }, value: { role: 'author' }, source_ref: 'a' },
    ]);
    expect(w.status).toBe(200);
    const view = (await t.get(`/v0/entities/${book}`)).body;
    expect(view).toMatchObject({ kind: 'book', name: 'The Long Orbit' });
    expect(view.incoming.map((f: any) => [f.predicate, f.subject.name])).toEqual([[wrote, 'Ursula Vance']]);
  });

  it('replaces a predicate it already has', async () => {
    const next = { ...books[1]!, subject_kinds: ['person', 'company'], meta: { label: 'Written by' } };
    expect((await t.post('/v0/admin/predicates', { predicates: [next] }, admin)).body).toEqual({ created: 0, updated: 1 });
    const listed = (await t.get('/v0/predicates')).body.find((p: any) => p.id === wrote);
    expect(listed).toMatchObject({ subject_kinds: ['person', 'company'], meta: { label: 'Written by' } });
  });

  it('refuses to turn an attribute into an edge or the reverse', async () => {
    const edge = await t.post('/v0/admin/predicates', { predicates: [{ ...books[2]!, object_kind: 'book', meta: {} }] }, admin);
    expect(edge.status).toBe(409);
    expect(edge.body.message).toBe(`${isbn} is an attribute and cannot become an edge`);
    const attr = await t.post('/v0/admin/predicates', { predicates: [{ ...books[1]!, object_kind: null }] }, admin);
    expect(attr.status).toBe(409);
  });

  it('rejects bad input per item and writes nothing', async () => {
    const fresh = `fresh_${tag}`;
    const r = await t.post(
      '/v0/admin/predicates',
      {
        predicates: [
          { id: fresh, subject_kinds: ['book'], object_kind: null, cardinality: 'one' },
          { id: 'Bad Id', subject_kinds: ['book'], cardinality: 'one' },
          { id: `x_${tag}`, subject_kinds: [], cardinality: 'one' },
          { id: `y_${tag}`, subject_kinds: ['book'], cardinality: 'one', meta: { identity: true } },
          { id: fresh, subject_kinds: ['book'], cardinality: 'one' },
          { id: `z_${tag}`, subject_kinds: ['book'], cardinality: 'one', meta: { colour: 'red' } },
        ],
      },
      admin,
    );
    expect(r.status).toBe(400);
    expect(r.body.details.map((d: any) => d.index)).toEqual([1, 2, 3, 4, 5]);
    expect(r.body.details[3].message).toBe(`${fresh} appears twice`);
    expect((await t.get('/v0/predicates')).body.some((p: any) => p.id === fresh)).toBe(false);
    expect((await t.post('/v0/admin/predicates', { predicates: [] }, admin)).status).toBe(400);
  });
});

describe('POST /v0/admin/kinds', () => {
  const id = 'game';
  it('makes a kind that can be named at once, and says what it is called', async () => {
    const made = await t.post('/v0/admin/kinds', { id, one: 'Board game', many: 'Board games' }, admin);
    expect([made.status, made.body]).toEqual([201, { id, one: 'Board game', many: 'Board games', hidden: false }]);
    const card = (await t.get('/v0/server')).body;
    expect(card.kinds).toContain(id);
    expect(card.kinds.indexOf(id)).toBeGreaterThan(card.kinds.indexOf('place'));
    expect(card.kind_names[id]).toEqual({ one: 'Board game', many: 'Board games' });
    const preds = (await t.get('/v0/predicates')).body;
    expect(preds.filter((p: any) => p.subject_kinds.includes(id)).map((p: any) => p.id)).toEqual(['avatar', 'description', 'name', 'website']);
    const w = await t.write('public/test', [{ subject: { mint: { id: `rbx:game:azul${tag}`, kind: id } }, predicate: 'name', value: 'Azul', source_ref: 'g' }]);
    expect(w.status).toBe(200);
  });

  it('renames and hides one it has, without touching its fields', async () => {
    const r = await t.post('/v0/admin/kinds', { id, one: 'Game', many: 'Games', hidden: true }, admin);
    expect(r.status).toBe(200);
    expect((await t.get('/v0/server')).body.kind_names[id]).toEqual({ one: 'Game', many: 'Games', hidden: true });
    expect((await t.get('/v0/predicates')).body.find((p: any) => p.id === 'name').subject_kinds.filter((k: string) => k === id)).toHaveLength(1);
  });

  it('refuses a bad id and the kinds people keep for themselves', async () => {
    expect((await t.post('/v0/admin/kinds', { id: 'Board Game', one: 'a', many: 'b' }, admin)).status).toBe(400);
    expect((await t.post('/v0/admin/kinds', { id: 'list', one: 'List', many: 'Lists' }, admin)).status).toBe(409);
  });
});

it('holds a person to a field that is one of a list', async () => {
  const mood = `mood_${tag}`;
  const field = { id: mood, subject_kinds: ['company'], object_kind: null, cardinality: 'one', meta: { label: 'Mood', value_type: 'text', options: ['Calm', 'Tense'] } };
  expect((await t.post('/v0/admin/predicates', { predicates: [{ ...field, meta: { ...field.meta, value_type: 'number' } }] }, admin)).status).toBe(400);
  expect((await t.post('/v0/admin/predicates', { predicates: [field] }, admin)).status).toBe(200);
  const made = (await t.post('/v0/admin/users', { id: `ed_${tag}`, role: 'editor' }, admin)).body;
  const auth = { authorization: `Bearer ${made.token}` };
  const add = (value: string) =>
    t.post('/v0/edits', { new: { it: { kind: 'company' } }, changes: [{ op: 'set', subject: { new: 'it' }, predicate: 'name', value: `Moody ${tag}` }, { op: 'set', subject: { new: 'it' }, predicate: mood, value }] }, auth);
  const wrong = await add('Loud');
  expect(wrong.status).toBeGreaterThanOrEqual(400);
  expect(JSON.stringify(wrong.body)).toContain('Mood is one of: Calm, Tense');
  expect((await add('Calm')).status).toBe(200);
});

it('reads what a person types the way the field is kept', async () => {
  const id = (name: string) => `${name}_${tag}`;
  const field = (name: string, value_type: string, meta: object) => ({ id: id(name), subject_kinds: ['company'], object_kind: null, cardinality: 'one', meta: { label: name, value_type, ...meta } });
  const save = (...predicates: object[]) => t.post('/v0/admin/predicates', { predicates }, admin);
  expect((await save(field('margin', 'text', { format: 'percent' }))).status).toBe(400);
  expect((await save(field('raised', 'number', { format: 'currency' }))).status).toBe(400);
  expect((await save(field('raised', 'number', { inverse: 'Raised by' }))).status).toBe(400);
  expect((await save(field('margin', 'number', { format: 'percent' }), field('raised', 'number', { format: 'currency', currency: 'USD' }), field('score', 'number', { format: 'rating' }), field('press', 'text', { format: 'email' }))).status).toBe(200);
  expect((await t.get('/v0/server')).body.field_formats).toContain('percent');

  const made = (await t.post('/v0/admin/users', { id: `fmt_${tag}`, role: 'editor' }, admin)).body;
  const add = (values: Record<string, unknown>) =>
    t.post('/v0/edits', { new: { it: { kind: 'company' } }, changes: Object.entries({ name: `Formatted ${tag}`, ...values }).map(([predicate, value]) => ({ op: 'set', subject: { new: 'it' }, predicate, value })) }, { authorization: `Bearer ${made.token}` });
  const wrong = await add({ [id('margin')]: 'lots', [id('raised')]: '€3M', [id('score')]: 6, [id('press')]: 'nobody' });
  for (const said of ['is not a number', 'is not in USD', 'is not a rating', 'is not an email address']) expect(JSON.stringify(wrong.body)).toContain(said);

  const right = await add({ [id('margin')]: '12.5%', [id('raised')]: '$1.2M', [id('score')]: '4', [id('press')]: 'Press@Example.com' });
  expect(right.status).toBe(200);
  const { facts } = (await t.get(`/v0/entities/${encodeURIComponent(right.body.entities.it)}`)).body;
  const value = (name: string) => facts.find((f: any) => f.predicate === id(name)).value;
  expect(['margin', 'raised', 'score', 'press'].map(value)).toEqual([12.5, 1_200_000, 4, 'press@example.com']);
});
