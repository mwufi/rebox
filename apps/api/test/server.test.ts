import { describe, expect, it } from 'vitest';
import { ADMIN, INGEST, nameClaim, setupApp, uid } from './helpers.js';

const open = setupApp();
const closed = setupApp({ config: { access: 'private', name: 'Reading room', description: 'Authors and their books.' } });
const admin = { authorization: `Bearer ${ADMIN}` };

describe('GET /v0/server', () => {
  it('describes a public server to an anonymous caller', async () => {
    const r = await open.get('/v0/server');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ rebox: 'v0', name: 'Rebox', description: null, access: 'public', you: { role: 'anonymous', can_read: true } });
    expect(r.body.kinds).toEqual([...r.body.kinds].sort());
    expect(r.body.kinds).toEqual(expect.arrayContaining(['company', 'person']));
    expect(r.body.kinds).not.toContain('*');
  });

  it('reports the role behind a token', async () => {
    expect((await open.get('/v0/server', admin)).body.you).toEqual({ role: 'admin', can_read: true });
    expect((await open.get('/v0/server', { authorization: `Bearer ${INGEST}` })).body.you.role).toBe('ingest');
    expect((await open.get('/v0/server', { authorization: 'Bearer nope' })).status).toBe(401);
  });
});

describe('REBOX_ACCESS=private', () => {
  it('still answers the server card and health without a token', async () => {
    const r = await closed.get('/v0/server');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ name: 'Reading room', description: 'Authors and their books.', access: 'private', kinds: [], you: { role: 'anonymous', can_read: false } });
    expect((await closed.get('/health')).status).toBe(200);
  });

  it('refuses every other read without a token', async () => {
    const id = uid('company');
    await closed.write('public/test', [nameClaim(id, 'Hidden Co')]);
    for (const path of ['/v0/stats', '/v0/predicates', '/v0/search?q=hidden', `/v0/entities/${id}`, '/v0/changes', '/v0/workers']) {
      const r = await closed.get(path);
      expect([path, r.status]).toEqual([path, 401]);
      expect(r.body.error).toBe('unauthorized');
    }
    expect((await closed.post('/v0/query', { find: 'company', where: [] })).status).toBe(401);
  });

  it('reads normally with a token', async () => {
    const id = uid('company');
    await closed.write('public/test', [nameClaim(id, 'Members Co')]);
    const r = await closed.get(`/v0/entities/${id}`, admin);
    expect(r.status).toBe(200);
    expect(r.body.name).toBe('Members Co');
    const card = (await closed.get('/v0/server', admin)).body;
    expect(card.you).toEqual({ role: 'admin', can_read: true });
    expect(card.kinds).toContain('company');
  });
});
