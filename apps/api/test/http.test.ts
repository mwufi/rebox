import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { createDb } from '../src/db.js';
import { createVocabCache } from '../src/vocab.js';
import { createWriter } from '../src/writer.js';
import { nameClaim, setupApp, uid } from './helpers.js';

const dir = mkdtempSync(join(tmpdir(), 'rebox-public-'));
writeFileSync(join(dir, 'index.html'), '<!doctype html><title>explorer</title><script>var a = 1;</script><script type="module" src="/assets/app.js"></script>');
mkdirSync(join(dir, 'assets'));
writeFileSync(join(dir, 'assets', 'app.js'), 'console.log(1)');
const t = setupApp({ publicDir: dir });

describe('ops and static', () => {
  it('GET /health', async () => {
    const r = await t.get('/health');
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ ok: true, db: true });
  });

  it('sets X-Request-Id, echoes a valid one, and logs JSON lines', async () => {
    const r = await t.get('/health');
    expect(r.headers.get('x-request-id')).toMatch(/^[0-9a-f-]{36}$/);
    const echoed = await t.get('/health', { 'x-request-id': 'abc-123' });
    expect(echoed.headers.get('x-request-id')).toBe('abc-123');
    const line = t.logs.find((l) => l.req_id === 'abc-123');
    expect(line).toMatchObject({ method: 'GET', path: '/health', status: 200, ms: expect.any(Number) });
  });

  it('CORS * on /v0/* for every method, and never on /internal', async () => {
    const r = await t.get('/v0/predicates', { origin: 'https://example.com' });
    expect(r.headers.get('access-control-allow-origin')).toBe('*');
    const w = await t.post('/internal/claims', {}, { origin: 'https://example.com' });
    expect(w.headers.get('access-control-allow-origin')).toBeNull();
    const q = await t.post('/v0/query', { find: 'person' }, { origin: 'https://example.com' });
    expect(q.headers.get('access-control-allow-origin')).toBe('*');
    const preflight = await t.app.request('/v0/query', {
      method: 'OPTIONS',
      headers: { origin: 'https://example.com', 'access-control-request-method': 'POST', 'access-control-request-headers': 'authorization,content-type' },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-methods')).toContain('POST');
    expect(preflight.headers.get('access-control-allow-headers')).toBe('authorization,content-type');
  });

  it('GET /v0/predicates and /v0/stats', async () => {
    const p = await t.get('/v0/predicates');
    const worked = p.body.find((x: any) => x.id === 'worked_at');
    expect(worked).toEqual({ id: 'worked_at', subject_kinds: ['person'], object_kind: 'company', cardinality: 'many', meta: expect.objectContaining({ filterable: true }) });
    await t.write('public/test', [nameClaim(uid('company'), 'Stats Co')]);
    const s = await t.get('/v0/stats');
    expect(s.status).toBe(200);
    expect(s.body.entities.company).toBeGreaterThan(0);
    expect(s.body.claims).toBe(s.body.layers.reduce((n: number, l: any) => n + l.claims, 0));
    expect(s.body.layers.every((l: any) => l.id.startsWith('public/'))).toBe(true);
    expect(s.body.last_seq).toBeGreaterThan(0);
  });

  it('JSON 404s for unknown API paths and entities; bad JSON is a 400', async () => {
    expect((await t.get('/v0/nope')).status).toBe(404);
    expect((await t.get('/v0/entities/rbx:person:nobody')).body).toEqual({ error: 'not_found', message: 'entity rbx:person:nobody not found' });
    const res = await t.app.request('/v0/query', { method: 'POST', body: '{', headers: { 'content-type': 'application/json' } });
    expect(res.status).toBe(400);
  });

  it('serves static files with SPA fallback for non-API paths', async () => {
    const asset = await t.app.request('/assets/app.js');
    expect(asset.status).toBe(200);
    expect(await asset.text()).toBe('console.log(1)');
    for (const path of ['/', '/e/rbx:person:x', '/search?q=a']) {
      const r = await t.app.request(path);
      expect(r.status, path).toBe(200);
      expect(await r.text()).toContain('<title>explorer</title>');
    }
    expect((await t.app.request('/v0/missing')).headers.get('content-type')).toContain('application/json');
  });

  it('tells the browser what the explorer page may load, and that nothing may frame it', async () => {
    const inline = createHash('sha256').update('var a = 1;').digest('base64');
    for (const path of ['/', '/e/rbx:person:x', '/assets/app.js']) {
      const h = (await t.app.request(path)).headers;
      const policy = h.get('content-security-policy') ?? '';
      expect(policy, path).toContain(`script-src 'self' 'sha256-${inline}'`);
      expect(policy).toContain("frame-ancestors 'none'");
      expect(policy).toContain("object-src 'none'");
      expect(policy).toContain('connect-src *');
      expect(h.get('x-frame-options')).toBe('DENY');
      expect(h.get('referrer-policy')).toBe('no-referrer');
      expect(h.get('x-content-type-options')).toBe('nosniff');
    }
    const api = (await t.app.request('/v0/stats')).headers;
    expect(api.get('x-content-type-options')).toBe('nosniff');
    expect(api.get('content-security-policy')).toBeNull();
  });

  it('marks an answer made for one caller as not to be kept', async () => {
    expect((await t.app.request('/v0/stats')).headers.get('cache-control')).toBeNull();
    expect((await t.app.request('/v0/stats', { headers: { authorization: 'Bearer test-admin-token' } })).headers.get('cache-control')).toBe('no-store');
    const refused = await t.app.request('/v0/stats', { headers: { authorization: 'Bearer nope' } });
    expect(refused.status).toBe(401);
  });

  it('stops a statement that takes too long, and answers with something to show', async () => {
    const url = inject('appUrl');
    const db = createDb(url, { statementTimeoutMs: 200 });
    const vocab = createVocabCache(db);
    const app = createApp({ config: loadConfig({ DATABASE_URL: url, REBOX_ENV: 'dev' }), db, vocab, writer: createWriter(db, vocab), log: () => {} });
    try {
      expect((await app.request('/v0/workers')).status).toBe(200);
      await t.owner.begin(async (tx) => {
        await tx`lock table worker in access exclusive mode`;
        const stopped = await app.request('/v0/workers');
        expect([stopped.status, await stopped.json()]).toEqual([503, { error: 'timeout', message: expect.stringContaining('took too long') }]);
      });
      expect((await app.request('/v0/workers')).status).toBe(200);
    } finally {
      await db.close();
    }
  });
});
