import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { localIdPrefix } from '../src/auth.js';
import { blockSchema } from '../src/pages.js';
import { asBlock, bindQuestion } from '../src/templates/bind.js';
import { checkTemplate } from '../src/templates/check.js';
import type { Template } from '../src/templates/format.js';
import type { Vocab } from '../src/vocab.js';
import { createTestDb, DB_NAME } from './global-setup.js';
import { ADMIN, nameClaim, ref, setupApp } from './helpers.js';

/** The product questions about founders and investors: contracts/templates/venture, explained in its README. */
const folder = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'contracts', 'templates', 'venture');
const read = (file: string) => JSON.parse(readFileSync(join(folder, file), 'utf8'));
interface Case {
  name: string;
  template: string;
  question: string;
  values: Record<string, unknown>;
  request: Record<string, unknown>;
  answers: { name: string; overlap?: { from: string; to: string }; because?: string[] }[];
}
const { cases } = read('expected.json') as { cases: Case[] };

type Auth = Record<string, string>;
const t = setupApp({ env: 'prod', urls: createTestDb(`${DB_NAME}_venture`) });
const admin: Auth = { authorization: `Bearer ${ADMIN}` };
const sample = (kind: string, slug: string) => `rbx:${kind}:sample-${slug}`;
const odile = sample('person', 'odile-fernsby');
const kofi = sample('person', 'kofi-almeida');
const hollis = sample('person', 'hollis-ferrante');
const pebble = sample('company', 'pebble-ventures');
const saltmarsh = sample('company', 'saltmarsh-capital');

let vocab: Vocab;
let ada: { id: string; auth: Auth };
let eve: typeof ada;
const templates = new Map<string, Template>();

async function account(id: string): Promise<typeof ada> {
  const r = await t.post('/v0/admin/users', { id, name: id, role: 'member' }, admin);
  expect(r.status).toBe(201);
  return { id, auth: { authorization: `Bearer ${r.body.token}` } };
}
async function ok(r: Promise<{ status: number; body: any }>, status = 200): Promise<any> {
  const { status: got, body } = await r;
  expect([got, body]).toEqual([status, body]);
  return body;
}
const question = (template: string, id: string) => templates.get(template)!.questions.find((q) => q.id === id)!;
function bind(template: string, id: string, values: Record<string, unknown>) {
  const r = bindQuestion(question(template, id), values, vocab);
  if (!r.ok) throw new Error(JSON.stringify(r.issues));
  return r.request;
}
const ask = (template: string, id: string, values: Record<string, unknown>, auth?: Auth) => ok(t.post('/v0/graph', bind(template, id, values), auth));
const names = (r: any): string[] => r.results.map((x: any) => x.entity.name);
const day = (at: string) => at.slice(0, 10);
const sentence = (f: any) => `${f.subject.name} ${f.predicate} ${f.object?.name ?? f.value}`;

beforeAll(async () => {
  await ok(t.post('/v0/admin/template', { id: 'venture', sample: true }, admin));
  await ok(t.write('public/venture-cases', read('fixture.json').claims));
  vocab = await t.deps.vocab.get();
  for (const file of ['founders.json', 'investors.json']) {
    const r = checkTemplate(read(file), vocab);
    if (!r.ok) throw new Error(JSON.stringify(r.issues));
    templates.set(file, r.template);
  }
  [ada, eve] = [await account('ada'), await account('eve')];
});

describe('the files', () => {
  it('say which words are missing on a graph without funds and rounds', () => {
    const only: Vocab = {
      ...vocab,
      kinds: new Set([...vocab.kinds].filter((k) => k !== 'round' && k !== 'fund')),
      predicates: new Map([...vocab.predicates].filter(([id]) => !['stage', 'raised', 'led', 'took_part_in', 'managed_by'].includes(id))),
    };
    expect(checkTemplate(read('founders.json'), only).ok).toBe(true);
    const r = checkTemplate(read('investors.json'), only);
    expect(r.ok ? [] : r.issues.map((i) => i.message)).toContain('unknown kind "round"');
  });

  it('offer every stage a round can have', () => {
    for (const q of templates.get('investors.json')!.questions) {
      for (const i of q.inputs) if (i.type === 'choice') expect(i.options.map((o) => o.value)).toEqual(vocab.predicates.get('stage')!.meta.options);
    }
  });

  it('have a case for every question but the one about private contacts', () => {
    const all = [...templates].flatMap(([file, { questions }]) => questions.map((q) => `${file} ${q.id}`));
    expect(all.filter((q) => !cases.some((c) => `${c.template} ${c.question}` === q))).toEqual(['founders.json shared_contacts']);
  });
});

describe('the answers', () => {
  it.each(cases.map((c) => [c.name, c] as const))('%s', async (_, c) => {
    const request = bind(c.template, c.question, c.values);
    expect(request).toEqual(c.request);
    expect(blockSchema.parse(asBlock(question(c.template, c.question), request))).toMatchObject({ show: 'connections', question: c.request });
    const r = await ask(c.template, c.question, c.values);
    expect(r.truncated).toBe(false);
    const got = r.results.map((x: any) => ({ name: x.entity.name, ...(x.overlap ? { overlap: { from: day(x.overlap.from), to: x.overlap.to === r.as_of ? 'now' : day(x.overlap.to) } } : {}), because: x.facts.map(sentence) }));
    const byName = (a: { name: string }, b: { name: string }) => (a.name < b.name ? -1 : 1);
    expect(got.sort(byName)).toEqual(c.answers);
  });

  it('refuse years that are the wrong way round', () => {
    const r = bindQuestion(question('founders.json', 'former_role_founders'), { employer: pebble, since: 2024, until: 2021 }, vocab);
    expect(r.ok ? [] : r.issues.map((i) => i.message)).toEqual(['start_year.from must not be after to']);
  });
});

describe('what others may not see', () => {
  const contacts = { left: odile, right: kofi };
  const route = { start: hollis, target: odile };

  it('contacts connect people only for whoever recorded them', async () => {
    const knows = (from: string, to: string) => ({ subject: ref(from), predicate: 'knows', object: ref(to), source_ref: 'met' });
    await ok(t.post('/v0/me/claims', { layer: `user/${ada.id}/notes`, claims: [knows(odile, hollis), knows(hollis, kofi)] }, ada.auth));
    const mine = await ask('founders.json', 'shared_contacts', contacts, ada.auth);
    expect(names(mine)).toEqual(['Hollis Ferrante']);
    expect(mine.results[0].facts.map(sentence).sort()).toEqual(['Hollis Ferrante knows Kofi Almeida', 'Odile Fernsby knows Hollis Ferrante']);
    expect((await ask('founders.json', 'connection_path', route, ada.auth)).results[0].facts.map(sentence)).toEqual(['Odile Fernsby knows Hollis Ferrante']);
    for (const auth of [eve.auth, undefined]) {
      expect((await ask('founders.json', 'shared_contacts', contacts, auth)).results).toEqual([]);
      const path = await ask('founders.json', 'connection_path', route, auth);
      expect(JSON.stringify(path)).not.toContain('"knows"');
    }
  });

  it('an investment that one person recorded is in nobody else\'s answer', async () => {
    const stealth = `local:company:${localIdPrefix(ada.id)}stealth`;
    const claims = [
      { subject: { mint: { id: stealth, kind: 'company' } }, predicate: 'name', value: 'Stealth Capital', source_ref: 'deal' },
      { subject: ref(stealth), predicate: 'led', object: ref('rbx:round:case-moss-b'), source_ref: 'deal' },
    ];
    await ok(t.post('/v0/me/claims', { layer: `user/${ada.id}/notes`, claims }, ada.auth));
    expect(names(await ask('investors.json', 'stage_firms', { stage: 'Series B' }, ada.auth)).sort()).toEqual(['Gale Partners', 'Hale Capital', 'Stealth Capital']);
    for (const auth of [eve.auth, undefined]) {
      expect(names(await ask('investors.json', 'stage_firms', { stage: 'Series B' }, auth)).sort()).toEqual(['Gale Partners', 'Hale Capital']);
    }
  });
});

describe('from an answer to work', () => {
  it('a founder with an explained match becomes a prospect in a private pipeline', async () => {
    const c = cases[1]!;
    const found = await ask(c.template, c.question, c.values, ada.auth);
    const match = found.results.find((r: any) => r.entity.id === kofi);
    expect(match.facts.map(sentence)).toEqual(expect.arrayContaining(['Kofi Almeida worked_at Halyard Data', 'Kofi Almeida founded Copperleaf AI']));
    const together = await ask('founders.json', 'colleagues_at', { person: odile, company: sample('company', 'halyard-data') }, ada.auth);
    expect(together.results.find((r: any) => r.entity.id === kofi).overlap.from).toMatch(/^2018-02-01/);

    const pipeline = await ok(t.post('/v0/crm/me/pipelines', { name: 'Prospects', kind: 'person' }, ada.auth), 201);
    await ok(t.post(`/v0/crm/me/pipelines/${pipeline.id}/cards`, { entity: match.entity.id }, ada.auth), 201);
    expect(JSON.stringify(await ok(t.get(`/v0/crm/me/pipelines/${pipeline.id}/cards`, ada.auth)))).toContain(kofi);
    expect((await t.get(`/v0/crm/me/pipelines/${pipeline.id}/cards`, eve.auth)).status).toBe(404);
  });

  it('chosen firms go to a list, are shared by link, and the link ends', async () => {
    const seed = await ask('investors.json', 'stage_firms', {}, ada.auth);
    const chosen: string[] = seed.results.map((r: any) => r.entity.id);
    expect(chosen.sort()).toEqual([pebble, saltmarsh]);

    const prefix = localIdPrefix(ada.id);
    const [list, hidden] = [`local:list:${prefix}seed-firms`, `local:company:${prefix}unannounced`];
    const has = (id: string, note?: string) => ({ subject: ref(list), predicate: 'includes', object: ref(id), value: note ? { note } : null, source_ref: list });
    const claims = [
      { subject: { mint: { id: list, kind: 'list' } }, predicate: 'name', value: 'Seed firms', source_ref: list },
      has(pebble, 'Passed on us in March'),
      has(saltmarsh),
      { ...nameClaim(hidden, 'Unannounced Capital') },
      has(hidden),
    ];
    await ok(t.post('/v0/me/claims', { layer: `user/${ada.id}/lists`, claims }, ada.auth));

    const share = (action: string, revision?: string, auth = ada.auth) => t.post('/v0/me/list-share', { list, action, revision }, auth);
    const secret = /Passed on us|Unannounced|unannounced|Series|"Seed"|stage|note/;
    expect((await share('preview', undefined, eve.auth)).status).toBe(404);
    const preview = await ok(share('preview'));
    const entries = [
      { id: pebble, kind: 'company', name: 'Pebble Ventures' },
      { id: saltmarsh, kind: 'company', name: 'Saltmarsh Capital' },
    ];
    expect(preview).toMatchObject({ title: 'Seed firms', entries, omitted: 1, token: null });
    expect(JSON.stringify(preview)).not.toMatch(secret);

    const { token } = await ok(share('share', preview.revision));
    const open = (auth?: Auth) => t.post('/v0/shared-list', { token }, auth);
    for (const auth of [undefined, eve.auth]) {
      const seen = await ok(open(auth));
      expect(seen).toEqual({ title: 'Seed firms', entries, shared_at: expect.any(String) });
      expect(JSON.stringify(seen)).not.toMatch(secret);
    }
    expect((await share('revoke', undefined, eve.auth)).status).toBe(200);
    expect((await open()).status).toBe(200);
    await ok(share('revoke'));
    expect((await open()).status).toBe(404);
    expect((await open(ada.auth)).status).toBe(404);
  });
});
