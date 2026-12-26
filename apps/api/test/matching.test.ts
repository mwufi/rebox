import { beforeAll, describe, expect, it } from 'vitest';
import { nameClaim, ref, setupApp, uid } from './helpers.js';

const t = setupApp();
const a = uid('person'),
  b = uid('person'),
  old = uid('person');
const key = (subject: string, predicate: string, value: string) => ({
  subject: ref(subject),
  predicate,
  value,
  source_ref: predicate,
});
const resolve = (keys: Record<string, string>, name?: string, headers?: Record<string, string>) =>
  t.post('/v0/resolve', { kind: 'person', name, keys }, headers);

beforeAll(async () => {
  const w = await t.write('public/lookup', [
    nameClaim(a, 'Alex Vale'),
    nameClaim(b, 'Alex Vale'),
    nameClaim(old, 'Alex'),
    key(a, 'x_handle', 'alex_v'),
    key(a, 'x_id', '772002'),
    key(old, 'github', 'alex-lab'),
    key(b, 'github', 'valeb'),
    key(b, 'x_handle', 'retired'),
  ]);
  expect(w.status).toBe(200);
  await t.owner`update entity set merged_into = ${a} where id = ${old}`;
  await t.owner`insert into layer (id, scope, owner, source) values ('user/alex/keys','user','alex','keys')`;
  await t.owner`insert into claim(layer_id,subject,predicate,value,source_ref,retract)
    values ('user/alex/keys',${a},'email','"alex@startup.test"','private',false),
           ('user/alex/keys',${b},'x_handle','"retired"','hide',true)`;
});

describe('Identity across sources', () => {
  it('normalizes and follows merges before comparing', async () => {
    const r = await resolve({ x_handle: '@ALEX_V', github: 'Alex-Lab' });
    expect(r.status, JSON.stringify(t.logs.slice(-2))).toBe(200);
    expect(r.body).toMatchObject({ status: 'matched', id: a, candidates: [{ entity: { id: a }, matched: ['github', 'x_handle'], conflicts: [] }] });
  });
  it('keeps incompatible identities and namesakes separate', async () => {
    const two = await resolve({ x_handle: 'alex_v', github: 'valeb' });
    expect(two.body).toMatchObject({ status: 'review', id: null });
    expect(two.body.candidates).toHaveLength(2);
    const clash = await resolve({ x_handle: 'alex_v', x_id: '8811' });
    expect(clash.body).toMatchObject({ status: 'review', id: null, candidates: [{ conflicts: ['x_id'] }] });
    const same = await resolve({}, 'alex VALE');
    expect(same.body.status).toBe('review');
    expect(same.body.candidates).toHaveLength(2);
    expect((await resolve({ email: 'info@example.test' })).body).toMatchObject({ status: 'unmatched', ignored: ['email'] });
    expect((await resolve({ headline: 'unused' })).status).toBe(400);
  });
  it('never offers automatic copy into the first of two incompatible matches', async () => {
    const r = await t.post('/v0/match', {
      entries: [
        { kind: 'person', name: 'Alex Vale', keys: { x_handle: ['alex_v'], github: ['valeb'] } },
        { kind: 'person', keys: { github: ['alex-lab'] } },
      ],
    });
    expect(r.body.entries[0]).toMatchObject({ same: null, named: [], review: true });
    expect(r.body.entries[1].same.id).toBe(a);
  });
  it('holds conflicting stable keys and ignores an identifier shared by many people', async () => {
    const r = await t.post('/v0/match', {
      entries: [
        { kind: 'person', keys: { x_id: ['772002', '444555'], x_handle: ['alex_v'] } },
        { kind: 'person', keys: { x_id: ['772002', '772002'] } },
      ],
    });
    expect(r.body.entries[0]).toMatchObject({ same: null, review: true });
    expect(r.body.entries[1].same.id).toBe(a);
    const crowd = Array.from({ length: 12 }, () => uid('person'));
    const w = await t.write(
      'public/lookup',
      crowd.flatMap((id) => [nameClaim(id, id), key(id, 'github', 'everyone')]),
    );
    expect(w.status).toBe(200);
    expect((await resolve({ github: 'everyone' })).body).toMatchObject({ status: 'unmatched', ignored: ['github'], candidates: [] });
  });
  it('does not join two people with one address and different accounts', async () => {
    const [mina, joon, lees] = [uid('person'), uid('person'), `${uid('person').split(':').pop()}@family.test`];
    const page = (who: string) => `https://linkedin.com/in/${who.split(':').pop()}`;
    await t.write('public/lookup', [nameClaim(mina, 'Mina Lee'), key(mina, 'linkedin', page(mina)), nameClaim(joon, 'Joon Lee'), key(joon, 'linkedin', page(joon))]);
    await t.owner`insert into claim(layer_id,subject,predicate,value,source_ref) values ('user/alex/keys',${mina},'email',${t.owner.json(lees)},'lees')`;
    const ask = (keys: Record<string, string>) => resolve({ email: lees, ...keys }, undefined, { 'x-rebox-viewer': 'alex' });
    expect((await ask({ linkedin: page('someone-else') })).body).toMatchObject({ status: 'review', id: null, candidates: [{ entity: { id: mina }, conflicts: ['linkedin'] }] });
    // Joon's own page says who it is, whoever else has the address.
    expect((await ask({ linkedin: page(joon) })).body).toMatchObject({ status: 'matched', id: joon });
    expect((await ask({ linkedin: page(mina) })).body.id).toBe(mina);
    expect((await ask({ github: 'mina-lee' })).body.id).toBe(mina);
    expect((await ask({})).body.id).toBe(mina);
  });
  it('only matches identifiers the viewer can see, including retractions', async () => {
    const headers = { 'x-rebox-viewer': 'alex' };
    const mail = { email: 'alex@startup.test' };
    expect((await resolve(mail)).body.candidates).toEqual([]);
    expect((await resolve(mail, undefined, headers)).body.id).toBe(a);
    expect((await resolve({ x_handle: 'retired' })).body.id).toBe(b);
    expect((await resolve({ x_handle: 'retired' }, undefined, headers)).body.status).toBe('unmatched');
  });
});
