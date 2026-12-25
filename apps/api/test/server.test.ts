import { webcrypto } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { ADMIN, INGEST, nameClaim, setupApp, uid } from './helpers.js';

const open = setupApp();
const closed = setupApp({ config: { access: 'private', name: 'Reading room', description: 'Authors and their books.' } });
const left = setupApp({ config: { movedTo: 'https://new.graph.test' } });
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
    expect((await open.get('/v0/server', admin)).body.you).toMatchObject({ role: 'admin', can_read: true, can: { manage: true, team: false } });
    expect((await open.get('/v0/server', { authorization: `Bearer ${INGEST}` })).body.you.role).toBe('ingest');
    expect((await open.get('/v0/server', { authorization: 'Bearer nope' })).status).toBe(401);
  });
});

describe('a server that moved', () => {
  it('says where it lives now, and says nothing when it has not moved', async () => {
    expect((await left.get('/v0/server')).body.moved_to).toBe('https://new.graph.test');
    expect('moved_to' in (await open.get('/v0/server')).body).toBe(false);
  });

  it('reads REBOX_MOVED_TO as an address and rejects anything else', () => {
    const env = { DATABASE_URL: 'postgres://x' };
    expect(loadConfig({ ...env, REBOX_MOVED_TO: 'https://new.graph.test/some/page' }).movedTo).toBe('https://new.graph.test');
    expect(loadConfig(env).movedTo).toBeNull();
    expect(() => loadConfig({ ...env, REBOX_MOVED_TO: 'new graph' })).toThrow(/REBOX_MOVED_TO/);
  });
});

describe('server identity', () => {
  const nonce = 'ab'.repeat(16);
  const verify = async (key: string, signature: string, text: string) => {
    const pub = await webcrypto.subtle.importKey('spki', Buffer.from(key, 'base64url'), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    return webcrypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pub, Buffer.from(signature, 'base64url'), Buffer.from(text));
  };

  it('puts one permanent id and key on the card, shared by every server on the database', async () => {
    const a = (await open.get('/v0/server')).body;
    const b = (await closed.get('/v0/server')).body;
    expect(a.id).toMatch(/^rbxs_[0-9a-f]{20}$/);
    expect(a.key).toMatch(/^[A-Za-z0-9_-]{100,}$/);
    expect([b.id, b.key]).toEqual([a.id, a.key]);
    expect((await open.get('/v0/server')).body.key).toBe(a.key);
  });

  it('proves it holds the key for an address it answers at', async () => {
    const card = (await open.get('/v0/server')).body;
    const r = await open.get(`/v0/server/proof?nonce=${nonce}&origin=${encodeURIComponent('https://graph.test')}`);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ id: card.id, key: card.key, origin: 'https://graph.test' });
    expect(await verify(card.key, r.body.signature, `rebox-proof-v1\n${nonce}\nhttps://graph.test`)).toBe(true);
    expect(await verify(card.key, r.body.signature, `rebox-proof-v1\n${'cd'.repeat(16)}\nhttps://graph.test`)).toBe(false);
  });

  it('refuses to prove anything for another address or a malformed nonce', async () => {
    const other = await open.get(`/v0/server/proof?nonce=${nonce}&origin=${encodeURIComponent('https://old.example')}`);
    expect(other.status).toBe(409);
    expect(other.body.signature).toBeUndefined();
    expect((await open.get('/v0/server/proof?nonce=short&origin=https%3A%2F%2Fgraph.test')).status).toBe(400);
    expect((await open.get(`/v0/server/proof?nonce=${nonce}`)).status).toBe(409);
  });

  it('proves itself to an anonymous caller on a private server', async () => {
    expect((await closed.get(`/v0/server/proof?nonce=${nonce}&origin=${encodeURIComponent('https://graph.test')}`)).status).toBe(200);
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
    expect(card.you).toMatchObject({ role: 'admin', can_read: true, can: { manage: true, team: false } });
    expect(card.kinds).toContain('company');
  });
});
