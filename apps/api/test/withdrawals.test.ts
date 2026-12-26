/** Who can hide a fact (docs/GRAPH.md): a bot takes back its own statement, a person removes it for everyone. */
import { beforeAll, describe, expect, it } from 'vitest';
import type { Tx } from '../src/db.js';
import { foldEdgeGroups } from '../src/fold.js';
import { ADMIN, nameClaim, ref, setupApp, uid } from './helpers.js';

const t = setupApp({ env: 'prod' });
const tag = `${process.pid}`;
const layer = (bot: string) => `public/${bot}${tag}`;
const bots = {} as { press: string; directory: string };
let editor: Record<string, string>;
beforeAll(async () => {
  for (const bot of ['press', 'directory'] as const) bots[bot] = await t.worker(layer(bot), { name: `${bot}${tag}` });
  // The one that takes its word back is the one that is trusted more.
  await t.owner`update worker set trust = 0.95 where id = ${bots.directory}`;
  const r = await t.post('/v0/admin/users', { id: `wd_${tag}`, name: 'Edi', role: 'editor' }, { authorization: `Bearer ${ADMIN}` });
  editor = { authorization: `Bearer ${r.body.token}` };
});
const say = async (bot: 'press' | 'directory', claims: object[]) => expect((await t.write(layer(bot), claims, { worker: bots[bot] })).status).toBe(200);

describe('a withdrawal by a bot', () => {
  /** Two bots state the same two facts, and the more trusted one then takes both back. */
  async function twoSources(withdraw: ('press' | 'directory')[]) {
    const [who, where, word] = [uid('person'), uid('company'), `w${tag}${uid('person').split('-').pop()}`];
    await say('press', [nameClaim(who, word), nameClaim(where, `${word} Inc`)]);
    const claims = (size: number, retract = false) => [
      { subject: ref(who), predicate: 'worked_at', object: ref(where), source_ref: 'job', retract },
      { subject: ref(where), predicate: 'headcount', value: size, source_ref: 'size', retract },
    ];
    await say('press', claims(10));
    await say('directory', claims(20));
    for (const bot of withdraw) await say(bot, claims(bot === 'press' ? 10 : 20, true));
    return { who, where, word };
  }
  /** Every way to read: page, evidence, paged links and their totals, filters, order and columns. */
  async function seen({ who, where, word }: Awaited<ReturnType<typeof twoSources>>) {
    const size = (await t.get(`/v0/entities/${where}`)).body.facts.find((f: any) => f.predicate === 'headcount')?.value;
    const find = async (query: object) => (await t.post('/v0/query', query)).body.results.map((r: any) => r.id);
    const sorted = await t.post('/v0/query', { find: 'company', where: [{ name: word }], sort: { predicate: 'headcount', order: 'desc' } });
    const groups = await t.db.withView({ visible: [layer('press'), layer('directory')], writable: [] }, (tx: Tx) => foldEdgeGroups(tx, { root: where, dir: 'in', perPredicate: 1 }));
    return {
      size,
      page: (await t.get(`/v0/entities/${who}`)).body.facts_counts.worked_at ?? 0,
      links: (await t.get(`/v0/entities/${where}/edges?dir=in`)).body.edges.length,
      total: groups.counts.worked_at ?? 0,
      bySize: size === undefined ? [] : await find({ find: 'company', where: [{ name: word }, { attr: { predicate: 'headcount', eq: size } }] }),
      byLink: await find({ find: 'person', where: [{ edge: { predicate: 'worked_at', to: where } }] }),
      sorted: [sorted.status, sorted.body.results.map((r: any) => r.id)],
    };
  }

  it('leaves standing what another bot says, wherever it is read', async () => {
    const it = await twoSources(['directory']);
    expect(await seen(it)).toEqual({ size: 10, page: 1, links: 1, total: 1, bySize: [it.where], byLink: [it.who], sorted: [200, [it.where]] });
    const { sources } = (await t.post('/v0/evidence', { subject: it.where, predicate: 'headcount' })).body;
    expect(sources.map((s: any) => [s.fact.value, s.verdict])).toEqual([[10, 'selected'], [20, 'withdrawn']]);
  });

  it('leaves an entry in the search under the other name the same bot gave it', async () => {
    const [who, one, two] = [uid('company'), `Onename${tag}`, `Twoname${tag}`];
    const claims = [{ ...nameClaim(who, one), source_ref: 'one' }, { ...nameClaim(who, two), source_ref: 'two' }];
    await say('press', claims);
    const found = async (q: string) => (await t.get(`/v0/search?q=${q}`)).body.map((r: any) => [r.id, r.name]);
    expect(await found(two)).toEqual([[who, two]]);
    await say('press', [{ ...claims[1], retract: true }]);
    expect(await found(one)).toEqual([[who, one]]);
    await say('press', [{ ...claims[0], retract: true }]);
    expect(await found(one)).toEqual([]);
  });

  it('hides the fact once nobody states it', async () => {
    const it = await twoSources(['directory', 'press']);
    expect(await seen(it)).toEqual({ size: undefined, page: 0, links: 0, total: 0, bySize: [], byLink: [], sorted: [200, [it.where]] });
    expect((await t.post('/v0/evidence', { subject: it.where, predicate: 'headcount' })).status).toBe(404);
  });

  it('does not undo what a person removed, whatever the bots say before or after', async () => {
    const it = await twoSources([]);
    const removed = await t.post('/v0/edits', { changes: [{ op: 'remove', subject: { id: it.where }, predicate: 'headcount' }, { op: 'remove', subject: { id: it.who }, predicate: 'worked_at', object: { id: it.where } }] }, editor);
    expect(removed.body).toMatchObject({ published: true });
    const nothing = { size: undefined, page: 0, links: 0, bySize: [], byLink: [], sorted: [200, [it.where]] };
    expect(await seen(it)).toMatchObject(nothing);
    await say('directory', [{ subject: ref(it.where), predicate: 'headcount', value: 20, source_ref: 'size', retract: true }]);
    await say('press', [{ subject: ref(it.where), predicate: 'headcount', value: 11, source_ref: 'size' }]);
    expect(await seen(it)).toMatchObject(nothing);
  });
});
