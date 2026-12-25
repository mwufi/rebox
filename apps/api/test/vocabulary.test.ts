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
