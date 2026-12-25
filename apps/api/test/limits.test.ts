import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config.js';
import { ADMIN, setupApp } from './helpers.js';

const t = setupApp({ config: { limits: true, trustProxy: true } });
const admin = { authorization: `Bearer ${ADMIN}` };
const from = (ip: string) => ({ 'x-forwarded-for': ip });
const until429 = async (send: () => Promise<{ status: number }>, max = 400) => {
  for (let n = 0; n < max; n++) if ((await send()).status === 429) return n;
  return null;
};

describe('limits', () => {
  // The buckets refill with time, so the clock stands still: a slow machine would let the next request through.
  beforeEach(() => void vi.useFakeTimers({ toFake: ['Date'] }));
  afterEach(() => void vi.useRealTimers());

  it('a visitor who searches without pause is told when to come back, and others are not', async () => {
    const search = (ip: string) => t.get('/v0/search?q=ada', from(ip));
    expect(await until429(() => search('198.51.100.7'))).toBeGreaterThanOrEqual(120);
    const r = await search('198.51.100.7');
    expect(r.status).toBe(429);
    expect(r.body).toEqual({ error: 'rate_limited', message: 'too many requests; try again in 1 second', retry_after: 1 });
    expect(r.headers.get('retry-after')).toBe('1');
    expect((await search('198.51.100.8')).status).toBe(200);
    // Asking for a page still works, and so does a made-up first hop not.
    expect((await t.get('/v0/predicates', from('198.51.100.7'))).status).toBe(200);
    expect((await search('203.0.113.9, 198.51.100.7')).status).toBe(429);
  });

  it('counts one IPv6 network as one address', async () => {
    let n = 0;
    expect(await until429(() => t.get('/v0/search?q=ada', from(`2001:db8:1:2:${(n++).toString(16)}::1`)))).toBeGreaterThanOrEqual(120);
    expect((await t.get('/v0/search?q=ada', from('2001:db8:1:3::1'))).status).toBe(200);
  });

  it('counts an account by itself, wherever it comes from', async () => {
    const make = async (id: string) => ({ authorization: `Bearer ${(await t.post('/v0/admin/users', { id }, admin)).body.token}` });
    const [eager, other] = [await make('eager'), await make('other')];
    let n = 0;
    const write = (who: Record<string, string>) => t.post('/v0/me/claims', {}, { ...who, ...from(`192.0.2.${n++ % 250}`) });
    expect(await until429(() => write(eager))).toBeGreaterThanOrEqual(300);
    expect((await write(other)).status).toBe(400);
  });

  it('slows down guessing at sign-in links', async () => {
    expect(await until429(() => t.post('/v0/auth/invite', { code: 'nope' }, from('198.51.100.20')))).toBeLessThan(40);
  });

  it('leaves the operator alone', async () => {
    expect(await until429(() => t.post('/v0/query', {}, admin), 350)).toBeNull();
  });

  it('is on in production and can be turned off', () => {
    const env = { DATABASE_URL: 'postgres://a:b@db/rebox' };
    expect(loadConfig({ ...env, REBOX_ENV: 'prod' })).toMatchObject({ limits: true, trustProxy: false });
    expect(loadConfig({ ...env, REBOX_ENV: 'prod', REBOX_TRUST_PROXY: 'true' })).toMatchObject({ limits: true, trustProxy: true });
    expect(loadConfig({ ...env, REBOX_ENV: 'prod', REBOX_RATE_LIMITS: 'off' }).limits).toBe(false);
    expect(loadConfig({ ...env, REBOX_ENV: 'dev' }).limits).toBe(false);
  });
});
