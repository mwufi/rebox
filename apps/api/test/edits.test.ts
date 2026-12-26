import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { GraphRole } from '../src/auth.js';
import { mintId } from '../src/changes.js';
import { ADMIN, mint, nameClaim, ref, setupApp, uid } from './helpers.js';

const t = setupApp({ env: 'prod' });
const admin = { authorization: `Bearer ${ADMIN}` };
const tag = `${process.pid}`;
type Who = { id: string; auth: Record<string, string> };
async function account(name: string, role: GraphRole): Promise<Who> {
  const id = `ed_${name}_${tag}`;
  const r = await t.post('/v0/admin/users', { id, name, role }, admin);
  return { id, auth: { authorization: `Bearer ${r.body.token}` } };
}
let member: Who, other: Who, editor: Who, steward: Who;
beforeAll(async () => {
  [member, other, editor, steward] = await Promise.all([account('mem', 'member'), account('oth', 'member'), account('edi', 'editor'), account('ste', 'steward')]);
});
afterEach(async () => {
  await t.patch('/v0/settings', { writes: 'reviewed' }, admin);
});

let n = 0;
const word = (s: string) => `${s}${tag}x${++n}`;
async function company(name = word('Co')) {
  const id = uid('company');
  await t.write('public/test', [nameClaim(id, name), { subject: ref(id), predicate: 'headcount', value: 10, source_ref: `h:${id}` }]);
  return id;
}
const set = (id: string, predicate: string, value: unknown, more = {}) => ({ op: 'set', subject: { id }, predicate, value, ...more });
const facts = async (id: string, predicate: string, who?: Who) => (await t.get(`/v0/entities/${id}`, who?.auth)).body.facts.filter((f: any) => f.predicate === predicate);
const value = async (id: string, predicate: string) => (await facts(id, predicate))[0]?.value;
const edit = (who: Who, body: Record<string, unknown>) => t.post('/v0/edits', body, who.auth);
const suggest = async (who: Who, body: Record<string, unknown>) => (await edit(who, { note: 'I work there', ...body })).body.suggestion;

describe('publishing', () => {
  it('an editor’s correction wins over a bot and carries their name and source', async () => {
    const id = await company();
    const r = await edit(editor, { changes: [set(id, 'headcount', 42)], source: 'https://acme.example/about', note: 'from their page' });
    expect(r).toMatchObject({ status: 200, body: { published: true, entities: {} } });
    expect((await facts(id, 'headcount'))[0]).toMatchObject({ value: 42, layer: 'public/people', by: { id: editor.id, name: 'edi' }, evidence: [{ url: 'https://acme.example/about' }] });
    await t.write('public/test', [{ subject: ref(id), predicate: 'headcount', value: 11, source_ref: `h:${id}` }]);
    expect(await value(id, 'headcount')).toBe(42);
    await edit(steward, { changes: [set(id, 'headcount', 43)] });
    expect(await value(id, 'headcount')).toBe(43);
  });

  it('removing hides a bot’s fact, and setting it again brings it back', async () => {
    const id = await company();
    await edit(editor, { changes: [{ op: 'remove', subject: { id }, predicate: 'headcount' }] });
    expect(await value(id, 'headcount')).toBeUndefined();
    await edit(editor, { changes: [set(id, 'headcount', 12)] });
    expect(await value(id, 'headcount')).toBe(12);
    const person = uid('person');
    await t.write('public/test', [nameClaim(person, word('P')), { subject: ref(person), predicate: 'worked_at', object: ref(id), source_ref: `w:${person}` }]);
    await edit(editor, { changes: [{ op: 'remove', subject: { id: person }, predicate: 'worked_at', object: { id } }] });
    expect(await facts(person, 'worked_at')).toEqual([]);
  });

  it('swaps one of many values without touching the others', async () => {
    const id = await company();
    const [a, b, c] = [word('a').toLowerCase(), word('b').toLowerCase(), word('c').toLowerCase()];
    await edit(editor, { changes: [set(id, 'x_handle', `@${a.toUpperCase()}`), set(id, 'x_handle', `https://x.com/${b}`)] });
    await edit(editor, { changes: [{ op: 'remove', subject: { id }, predicate: 'x_handle', value: a }, set(id, 'x_handle', c)] });
    expect((await facts(id, 'x_handle')).map((f: any) => f.value).sort()).toEqual([b, c].sort());
  });

  it('adds a new company and links a person to it, with the id a bot would give it', async () => {
    const domain = `${word('new')}.example`.toLowerCase();
    const person = uid('person');
    await t.write('public/test', [nameClaim(person, word('P'))]);
    const body = {
      new: { c: { kind: 'company' } },
      changes: [
        { op: 'set', subject: { new: 'c' }, predicate: 'name', value: 'Newco' },
        { op: 'set', subject: { new: 'c' }, predicate: 'domain', value: `https://www.${domain}/about` },
        { op: 'set', subject: { id: person }, predicate: 'worked_at', object: { new: 'c' }, value: { title: 'CTO' }, valid_from: '2021-01-01' },
      ],
    };
    const r = await edit(editor, body);
    const id = r.body.entities.c;
    expect(id).toBe(mintId('company', new Map([['domain', [domain]]])));
    expect((await facts(person, 'worked_at'))[0]).toMatchObject({ object: { id, name: 'Newco' }, value: { title: 'CTO' } });
    expect(await edit(editor, body)).toMatchObject({ status: 409, body: { error: 'exists', entities: { c: { id, name: 'Newco' } } } });
  });

  it('mints like the worker does', () => {
    expect(mintId('company', new Map([['domain', ['stripe.com']], ['github', ['stripe']]]))).toBe('rbx:company:yoj4eup6o2xxjlq7khew');
    expect(mintId('person', new Map())).toBeNull();
  });

  it.each([
    ['an unknown predicate', { changes: [set('rbx:company:none', 'nope', 1)] }],
    ['a missing entity', { changes: [set('rbx:company:none', 'headcount', 1)] }],
    ['a private id', { changes: [set('local:company:t-x', 'headcount', 1)] }],
    ['a new thing with no name', { new: { c: { kind: 'company' } }, changes: [{ op: 'set', subject: { new: 'c' }, predicate: 'headcount', value: 1 }] }],
    ['a new thing nobody declared', { changes: [{ op: 'set', subject: { new: 'c' }, predicate: 'name', value: 'x' }] }],
    ['no changes', { changes: [] }],
    ['a script as the source', { changes: [set('rbx:company:none', 'headcount', 1)], source: 'javascript:alert(1)' }],
  ])('refuses %s', async (_what, body) => {
    expect((await edit(editor, body)).status).toBe(400);
  });

  it('a private predicate and a wrong value are refused by name', async () => {
    const person = uid('person');
    await t.write('public/test', [nameClaim(person, word('P'))]);
    expect((await edit(editor, { changes: [set(person, 'email', 'a@b.example')] })).body.details[0].message).toContain('private');
    const id = await company();
    expect((await edit(editor, { changes: [set(id, 'headcount', 'many')] })).body.details[0]).toMatchObject({ index: 0 });
    expect((await edit(editor, { changes: [set(id, 'domain', 'not a domain')] })).body.details[0].message).toContain('not a valid Domain');
  });
});

describe('suggesting', () => {
  it('a member’s change waits, unseen, until a steward accepts it', async () => {
    const id = await company();
    const secret = word('hidden');
    const r = await edit(member, { changes: [set(id, 'description', secret)], note: 'I work there' });
    expect(r).toMatchObject({ status: 202, body: { published: false, suggestion: { status: 'open', author: { id: member.id } } } });
    const sid = r.body.suggestion.id;
    for (const path of [`/v0/entities/${id}`, `/v0/entities/${id}/history`, '/v0/edits', '/v0/changes?after=0', `/v0/search?q=${secret}`]) {
      expect([path, JSON.stringify((await t.get(path, editor.auth)).body).includes(secret)]).toEqual([path, false]);
    }
    expect((await t.get('/v0/suggestions', other.auth)).body.suggestions).toEqual([]);
    expect((await t.get('/v0/suggestions', member.auth)).body.suggestions.map((s: any) => s.id)).toEqual([sid]);
    const seen = (await t.get('/v0/suggestions', steward.auth)).body.suggestions.find((s: any) => s.id === sid);
    expect(seen.changes).toEqual([expect.objectContaining({ op: 'set', predicate: 'description', value: secret, current: null, subject: expect.objectContaining({ id }) })]);
    expect((await t.post(`/v0/suggestions/${sid}/accept`, {}, editor.auth)).status).toBe(403);

    const done = await t.post(`/v0/suggestions/${sid}/accept`, {}, steward.auth);
    expect(done.body).toMatchObject({ status: 'accepted', decided_by: { id: steward.id } });
    expect((await facts(id, 'description'))[0]).toMatchObject({ value: secret, by: { id: member.id } });
    const [event] = (await t.get(`/v0/entities/${id}/history`)).body.events;
    expect(event).toMatchObject({ type: 'edit', by: { id: member.id }, approved_by: { id: steward.id }, note: 'I work there', suggestion_id: sid });
    expect((await t.post(`/v0/suggestions/${sid}/accept`, {}, steward.auth)).status).toBe(409);
  });

  it('shows the reviewer what would be replaced', async () => {
    const id = await company();
    const s = await suggest(member, { changes: [set(id, 'headcount', 99), { op: 'remove', subject: { id }, predicate: 'headcount' }] });
    expect(s.changes.map((c: any) => c.current.value)).toEqual([10, 10]);
  });

  it('two stewards deciding at once decide once', async () => {
    const id = await company();
    const s = await suggest(member, { changes: [set(id, 'headcount', 77)] });
    const both = await Promise.all([
      t.post(`/v0/suggestions/${s.id}/accept`, {}, steward.auth),
      t.post(`/v0/suggestions/${s.id}/decline`, { reason: 'no' }, admin),
    ]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await value(id, 'headcount')).toBe(both[0].status === 200 ? 77 : 10);
  });

  it('declining leaves the graph alone and tells the author why; withdrawing is the author’s', async () => {
    const id = await company();
    const a = await suggest(member, { changes: [set(id, 'headcount', 1)] });
    await t.post(`/v0/suggestions/${a.id}/decline`, { reason: 'No source' }, steward.auth);
    expect((await t.get('/v0/suggestions?status=declined', member.auth)).body.suggestions[0]).toMatchObject({ id: a.id, reason: 'No source' });
    expect(await value(id, 'headcount')).toBe(10);
    const b = await suggest(member, { changes: [set(id, 'headcount', 2)] });
    expect((await t.post(`/v0/suggestions/${b.id}/withdraw`, {}, other.auth)).status).toBe(404);
    expect((await t.post(`/v0/suggestions/${b.id}/withdraw`, {}, member.auth)).body.status).toBe('withdrawn');
  });

  it('needs a source or a note, and is checked before it is filed', async () => {
    const id = await company();
    expect((await edit(member, { changes: [set(id, 'headcount', 5)] })).body.details[0].message).toContain('source');
    expect((await edit(member, { changes: [set(id, 'headcount', 'five')], note: 'x' })).status).toBe(400);
    expect(await value(id, 'headcount')).toBe(10);
    expect(await t.owner`select 1 from edit where subject = ${id}`).toHaveLength(0);
  });

  it('a suggested new company that appeared meanwhile gets the facts, not a second page', async () => {
    const domain = `${word('late')}.example`.toLowerCase();
    const s = await suggest(member, {
      new: { c: { kind: 'company' } },
      changes: [
        { op: 'set', subject: { new: 'c' }, predicate: 'name', value: 'My Name For It' },
        { op: 'set', subject: { new: 'c' }, predicate: 'domain', value: domain },
        { op: 'set', subject: { new: 'c' }, predicate: 'headcount', value: 7 },
      ],
    });
    expect(s.changes[0].subject).toEqual({ new: 'c', kind: 'company', name: 'My Name For It' });
    const id = await company('Real Name');
    await t.write('public/test', [{ subject: ref(id), predicate: 'domain', value: domain, source_ref: `d:${id}` }]);
    expect((await t.post(`/v0/suggestions/${s.id}/accept`, {}, steward.auth)).body.entities).toEqual({ c: id });
    expect([await value(id, 'name'), await value(id, 'headcount')]).toEqual(['Real Name', 7]);
  });

  it('the who-writes switch decides', async () => {
    const id = await company();
    await t.patch('/v0/settings', { writes: 'closed' }, admin);
    expect((await edit(member, { changes: [set(id, 'headcount', 5)], note: 'x' })).status).toBe(403);
    await t.patch('/v0/settings', { writes: 'open' }, admin);
    expect((await edit(member, { changes: [set(id, 'headcount', 5)] })).body.published).toBe(true);
  });

  it('one person cannot bury the queue', async () => {
    const flood = await account('flood', 'member');
    const id = await company();
    await t.owner`insert into suggestion (author, changes, note) select ${flood.id}, '{"new":{},"changes":[]}', 'x' from generate_series(1, 100)`;
    expect((await edit(flood, { changes: [set(id, 'headcount', 5)], note: 'x' })).status).toBe(409);
    await t.owner`delete from suggestion where author = ${flood.id}`;
  });

  it('the card tells a steward how many wait', async () => {
    const before = (await t.get('/v0/server', steward.auth)).body.you.waiting;
    await suggest(member, { changes: [set(await company(), 'headcount', 3)] });
    expect((await t.get('/v0/server', steward.auth)).body.you.waiting).toBe(before + 1);
    expect((await t.get('/v0/server', member.auth)).body.you.waiting).toBeUndefined();
  });
});

describe('history and undo', () => {
  const history = async (id: string, who?: Who) => (await t.get(`/v0/entities/${id}/history`, who?.auth)).body.events;

  it('shows people, bots and merges, newest first, with what changed', async () => {
    const [a, b] = [await company('Kept'), await company('Merged away')];
    await edit(editor, { changes: [set(b, 'headcount', 20)] });
    await edit(steward, { changes: [set(b, 'headcount', 30)], note: 'recount' });
    await t.post('/v0/admin/merge', { from: b, into: a }, steward.auth);
    const events = await history(a);
    expect(events.map((e: any) => e.type)).toEqual(['merge', 'edit', 'edit', 'bot', 'bot'].slice(0, events.length));
    expect(events[0]).toMatchObject({ by: { id: steward.id }, from: { id: b }, into: { id: a }, undone: false });
    expect(events[1]).toMatchObject({ by: { name: 'ste' }, note: 'recount', undone: false, changes: [{ predicate: 'headcount', before: { value: 20 }, after: { value: 30 } }] });
    expect(events[2].changes[0].before).toBeNull();
    expect(events.at(-1)).toMatchObject({ type: 'bot', source: 'test' });
    const first = (await t.get(`/v0/entities/${a}/history?limit=2`)).body;
    const rest = (await t.get(`/v0/entities/${a}/history?limit=50&before=${first.next}`)).body;
    expect([...first.events, ...rest.events]).toEqual(events);
  });

  it('says which merges still stand', async () => {
    const [a, b] = [await company(), await company()];
    const merges = async () => (await history(a)).filter((e: any) => e.type !== 'bot').map((e: any) => [e.type, e.undone]);
    await t.post('/v0/admin/merge', { from: b, into: a }, steward.auth);
    await t.post('/v0/admin/split', { id: b }, steward.auth);
    expect(await merges()).toEqual([['split', false], ['merge', true]]);
    await t.post('/v0/admin/merge', { from: b, into: a }, steward.auth);
    expect(await merges()).toEqual([['merge', false], ['split', true], ['merge', true]]);
  });

  it('undo and deletion affect one employment period even after a different one changed', async () => {
    const id = await company(), person = uid('person');
    await t.write('public/test',[nameClaim(person,word('Employee'))]);
    const role = (episode:string, title:string, year:number) => set(person,'worked_at',{episode,title},{
      object:{id},valid_from:`${year}-01-01`,valid_to:`${year}-12-31`,
    });
    const both = await edit(editor,{changes:[role('early','First',2016),role('late','Later',2020)]});
    expect(both.status,JSON.stringify(both.body)).toBe(200);
    expect(await facts(person,'worked_at')).toHaveLength(2);
    const one = await edit(editor,{changes:[role('early','Corrected',2016)]});
    await edit(editor,{changes:[role('late','Second',2020)]});
    const undo = await t.post(`/v0/edits/${one.body.action}/undo`, {}, steward.auth);
    expect(undo.status,JSON.stringify(undo.body)).toBe(200);
    const titles = async () => (await facts(person,'worked_at')).map((f:any)=>f.value.title).sort();
    expect(await titles()).toEqual(['First','Second']);
    const remove = await edit(editor,{changes:[{op:'remove',subject:{id:person},predicate:'worked_at',object:{id},value:{episode:'early'}}]});
    expect(remove.status,JSON.stringify(remove.body)).toBe(200);
    expect(await titles()).toEqual(['Second']);
    await t.post(`/v0/edits/${remove.body.action}/undo`, {}, steward.auth);
    expect(await titles()).toEqual(['First','Second']);
  });

  it('undo puts back the value before, and can itself be undone', async () => {
    const id = await company();
    await edit(editor, { changes: [set(id, 'headcount', 20)] });
    const { action } = (await edit(editor, { changes: [set(id, 'headcount', 666), set(id, 'description', 'spam')] })).body;
    const back = await t.post(`/v0/edits/${action}/undo`, { note: 'vandalism' }, steward.auth);
    expect(back.status).toBe(200);
    expect([await value(id, 'headcount'), await value(id, 'description')]).toEqual([20, undefined]);
    const events = await history(id);
    expect(events[0]).toMatchObject({ undoes: action, note: 'vandalism', by: { id: steward.id } });
    expect(events.find((e: any) => e.id === action).undone).toBe(true);
    expect((await t.post(`/v0/edits/${action}/undo`, {}, steward.auth)).status).toBe(409);
    await t.post(`/v0/edits/${back.body.action}/undo`, {}, steward.auth);
    expect([await value(id, 'headcount'), await value(id, 'description')]).toEqual([666, 'spam']);
  });

  it('an older change cannot be undone past a newer one', async () => {
    const id = await company();
    const first = (await edit(editor, { changes: [set(id, 'headcount', 1)] })).body.action;
    await edit(steward, { changes: [set(id, 'headcount', 2)] });
    expect((await t.post(`/v0/edits/${first}/undo`, {}, steward.auth)).status).toBe(409);
    expect(await value(id, 'headcount')).toBe(2);
  });

  it('undoing the creation of a page removes the page', async () => {
    const r = await edit(editor, { new: { p: { kind: 'person' } }, changes: [{ op: 'set', subject: { new: 'p' }, predicate: 'name', value: 'Made Up' }] });
    const id = r.body.entities.p;
    expect((await t.get(`/v0/entities/${id}`)).status).toBe(200);
    await t.post(`/v0/edits/${r.body.action}/undo`, {}, steward.auth);
    expect((await t.get(`/v0/entities/${id}`)).status).toBe(404);
  });

  it('a steward undoes anyone’s change; others only their own, while they may publish', async () => {
    const id = await company();
    const mine = (await edit(editor, { changes: [set(id, 'headcount', 1)] })).body.action;
    expect((await t.post(`/v0/edits/${mine}/undo`, {}, member.auth)).status).toBe(403);
    expect((await t.post(`/v0/edits/${mine}/undo`, {}, editor.auth)).status).toBe(200);
    const theirs = (await edit(steward, { changes: [set(id, 'headcount', 2)] })).body.action;
    expect((await t.post(`/v0/edits/${theirs}/undo`, {}, editor.auth)).status).toBe(403);
  });

  it('Team changes are in the Team’s history only, and can be undone there', async () => {
    const id = await company();
    const word_ = word('teamnote');
    await t.post('/v0/me/claims', { layer: 'firm/crm', claims: [{ subject: { id }, predicate: 'description', value: word_, source_ref: 'people' }] }, editor.auth);
    const [event] = await history(id, editor);
    expect(event).toMatchObject({ layer: 'firm/crm', changes: [{ after: { value: word_ } }] });
    for (const who of [undefined, member]) expect(JSON.stringify([await history(id, who), (await t.get('/v0/edits', who?.auth)).body])).not.toContain(word_);
    expect((await t.post(`/v0/edits/${event.id}/undo`, {}, member.auth)).status).toBe(404);
    expect((await t.post(`/v0/edits/${event.id}/undo`, {}, editor.auth)).status).toBe(200);
    expect(await facts(id, 'description', editor)).toEqual([]);
  });

  it('the feed lists recent changes by everyone, or by one person', async () => {
    const id = await company();
    await edit(steward, { changes: [set(id, 'headcount', 5)] });
    const all = (await t.get('/v0/edits?limit=1')).body;
    expect(all.events[0].by.id).toBe(steward.id);
    const by = (await t.get(`/v0/edits?by=${editor.id}`)).body.events;
    expect(new Set(by.map((e: any) => e.by.id))).toEqual(new Set([editor.id]));
  });
});

describe('reporting a duplicate', () => {
  it('leaves the queue when somebody merges the pair from elsewhere', async () => {
    const [a, b, c] = [await company(), await company(), await company()];
    const { review_id } = (await t.post(`/v0/entities/${a}/duplicate`, { of: b }, member.auth)).body;
    const other_id = (await t.post(`/v0/entities/${a}/duplicate`, { of: c }, member.auth)).body.review_id;
    await t.post('/v0/admin/merge', { from: b, into: a }, steward.auth);
    const open = (await t.get('/v0/review', steward.auth)).body.map((i: any) => i.id);
    expect([open.includes(review_id), open.includes(other_id)]).toEqual([false, true]);
  });

  it('puts the pair in the review queue once', async () => {
    const [a, b] = [await company(), await company()];
    const r = await t.post(`/v0/entities/${a}/duplicate`, { of: b, note: 'same website' }, member.auth);
    expect(r.status).toBe(201);
    expect((await t.post(`/v0/entities/${b}/duplicate`, { of: a }, other.auth)).body).toEqual(r.body);
    const item = (await t.get('/v0/review', steward.auth)).body.find((i: any) => i.id === r.body.review_id);
    expect(item).toMatchObject({ kind: 'possible_duplicate', entity_ids: [a, b].sort(), reason: 'same website', evidence: [{ by: member.id, note: 'same website' }] });
    expect((await t.post(`/v0/entities/${a}/duplicate`, { of: a }, member.auth)).status).toBe(409);
    const person = uid('person');
    await t.write('public/test', [{ subject: mint(person), predicate: 'name', value: 'P', source_ref: 'x' }]);
    expect((await t.post(`/v0/entities/${a}/duplicate`, { of: person }, member.auth)).status).toBe(400);
    await t.owner`insert into review_item (kind, entity_ids, reason, evidence) select 'possible_duplicate', array['flood', n::text], 'x', ${t.owner.json([{ by: member.id }])} from generate_series(1, 100) n`;
    expect((await t.post(`/v0/entities/${a}/duplicate`, { of: await company() }, member.auth)).status).toBe(409);
    await t.owner`delete from review_item where entity_ids[1] = 'flood'`;
  });
});
