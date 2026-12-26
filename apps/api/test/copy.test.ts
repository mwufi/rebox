/** docs/PROTOCOL.md, "Copy": the public graph in pages, for a server that keeps a copy. */
import { beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, DB_NAME } from './global-setup.js';
import { ADMIN, nameClaim, setupApp } from './helpers.js';

const urls = createTestDb(`${DB_NAME}_copy`);
const pub = setupApp({ urls, env: 'prod' });
const closed = setupApp({ urls, env: 'prod', config: { access: 'private' } });
let owner: Record<string, string>;
const c = (n: string) => `rbx:company:${n}`;
const p = (n: string) => `rbx:person:${n}`;
const fact = (subject: string, predicate: string, value: unknown, more: object = {}) => ({ subject: { id: subject }, predicate, value, source_ref: 'test', ...more });

beforeAll(async () => {
  const admin = { authorization: `Bearer ${ADMIN}` };
  owner = { authorization: `Bearer ${(await pub.post('/v0/admin/users', { id: 'owner', name: 'owner', role: 'owner' }, admin)).body.token}` };
  await pub.write('public/test', [
    nameClaim(c('acme'), 'Acme'), nameClaim(c('beta'), 'Beta'), nameClaim(c('beta-labs'), 'Beta Labs'), nameClaim(p('ana'), 'Ana'),
    fact(p('ana'), 'worked_at', { title: 'CEO' }, { object: { id: c('acme') }, valid_from: '2020-01-01' }),
    fact(c('beta-labs'), 'description', 'Labs'),
  ]);
  await pub.post('/v0/admin/merge', { from: c('beta-labs'), into: c('beta') }, admin);
  await pub.post('/v0/me/claims', { layer: 'firm/notes', claims: [fact(c('acme'), 'description', 'TEAMSECRET')] }, owner);
});

describe('handing out a copy', () => {
  it('pages through every entry with what the graph says now', async () => {
    const seen: any[] = [];
    let after = '';
    for (let next: string | null = ''; next !== null; after = next!) {
      const r: any = await pub.get(`/v0/copy?limit=2&after=${after}`);
      expect(r.status).toBe(200);
      expect(r.body.entries.length).toBeLessThanOrEqual(2);
      seen.push(...r.body.entries);
      next = r.body.next;
      if (next === null) break;
    }
    const ids = seen.map((e) => e.id);
    expect(ids).toEqual([...ids].sort());
    expect(ids).toEqual(expect.arrayContaining([c('acme'), p('ana')]));
    // One that was merged says into what; its facts are with the other.
    expect(seen.find((e) => e.id === c('beta-labs'))).toEqual({ id: c('beta-labs'), merged_into: c('beta'), facts: [] });
    expect(seen.find((e) => e.id === c('beta')).facts).toContainEqual({ predicate: 'description', value: 'Labs' });
    expect(seen.find((e) => e.id === p('ana')).facts).toContainEqual({ predicate: 'worked_at', object: c('acme'), value: { title: 'CEO' }, from: '2020-01-01T00:00:00.000Z' });
  });
  it('answers for some, and says which are not there', async () => {
    const r = await pub.post('/v0/copy', { ids: [c('acme'), c('nothing')] });
    expect(r.body).toMatchObject({ entries: [{ id: c('acme') }], gone: [c('nothing')], rest: [] });
  });
  it('leaves out an entry once everything about it was withdrawn, unless a link leads to it', async () => {
    const [name, about] = [nameClaim(c('gone'), 'Gone'), fact(c('gone'), 'description', 'For now')];
    await pub.write('public/test', [name, about]);
    const ask = async () => (await pub.post('/v0/copy', { ids: [c('gone')] })).body;
    expect((await ask()).entries).toHaveLength(1);
    const link = fact(p('ana'), 'worked_at', null, { object: { id: c('gone') }, source_ref: 'gone' });
    await pub.write('public/test', [link, { ...name, retract: true }, { ...about, retract: true }]);
    expect(await ask()).toMatchObject({ entries: [{ id: c('gone'), facts: [] }], gone: [] });
    await pub.write('public/test', [{ ...link, retract: true }]);
    expect(await ask()).toMatchObject({ entries: [], gone: [c('gone')], rest: [] });
    const all = (await pub.get('/v0/copy')).body.entries.map((e: any) => e.id);
    expect(all).toContain(c('acme'));
    expect(all).not.toContain(c('gone'));
  });
  it('never holds what is private, whoever asks, and a graph for members hands out none', async () => {
    expect(JSON.stringify((await pub.get('/v0/copy', owner)).body)).not.toContain('TEAMSECRET');
    expect((await closed.get('/v0/copy', owner)).status).toBe(403);
  });
});
