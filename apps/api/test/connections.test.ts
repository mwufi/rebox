import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { GraphRole } from '../src/auth.js';
import { parseCalendar } from '../src/connect/calendar.js';
import { syncDue } from '../src/connect/connections.js';
import { checkLink, isPublicAddress, readLink } from '../src/connect/fetch.js';
import { connectDeps } from '../src/connect/routes.js';
import { ADMIN, setupApp } from './helpers.js';

const DAY = 86_400_000;
const stamp = (d: Date) => d.toISOString().replace(/[-:]|\.\d+/g, '');
const referenceTime = Math.floor(Date.now() / 1000) * 1000;
const at = (days: number) => new Date(referenceTime + days * DAY);

interface Ev {
  uid: string;
  days: number;
  title?: string;
  people: string[];
  more?: string[];
}
const event = ({ uid, days, title, people, more = [] }: Ev) =>
  ['BEGIN:VEVENT', `UID:${uid}`, `DTSTART:${stamp(at(days))}`, `DTEND:${stamp(new Date(at(days).getTime() + 30 * 60_000))}`, ...(title ? [`SUMMARY:${title}`] : []), ...people.map((p) => `ATTENDEE;${p}`), ...more, 'END:VEVENT'].join('\r\n');
const invited = (email: string, name = email, status = 'ACCEPTED') => `CUTYPE=INDIVIDUAL;PARTSTAT=${status};CN=${name}:mailto:${email}`;
const calendar = (name: string, events: Ev[]) => ['BEGIN:VCALENDAR', 'VERSION:2.0', `X-WR-CALNAME:${name}`, ...events.map(event), 'END:VCALENDAR'].join('\r\n');

describe('reading a calendar', () => {
  const me = invited('zen@firm.test');
  const titles = (events: Ev[]) => parseCalendar(calendar('zen@firm.test', events), []).items.map((i) => i.title);

  it('keeps meetings with others and leaves out what is private, cancelled, declined, all day or a crowd', () => {
    const bob = invited('Bob@acme.test', 'Bob Hill');
    const crowd = Array.from({ length: 30 }, (_, i) => invited(`p${i}@x.test`));
    expect(
      titles([
        { uid: 'a', days: -3, title: 'Kept', people: [me, bob] },
        { uid: 'b', days: -3, title: 'Private', people: [me, bob], more: ['CLASS:PRIVATE'] },
        { uid: 'c', days: -3, title: 'Cancelled', people: [me, bob], more: ['STATUS:CANCELLED'] },
        { uid: 'd', days: -3, title: 'I said no', people: [invited('zen@firm.test', 'Zen', 'DECLINED'), bob] },
        { uid: 'e', days: -3, title: 'They said no', people: [me, invited('bob@acme.test', 'Bob', 'DECLINED')] },
        { uid: 'f', days: -3, title: 'Alone', people: [me] },
        { uid: 'g', days: -3, title: 'Webinar', people: [me, ...crowd] },
        { uid: 'h', days: -500, title: 'Long ago', people: [me, bob] },
        { uid: 'i', days: 90, title: 'Far off', people: [me, bob] },
        { uid: 'j', days: -3, title: 'A room', people: [me, 'CUTYPE=RESOURCE;CN=Room:mailto:r1@resource.calendar.google.com'] },
        { uid: 'k', days: -3, title: 'Colleagues', people: [me, invited('ann@firm.test')] },
      ]),
    ).toEqual(['Kept']);
    const [item] = parseCalendar(calendar('zen@firm.test', [{ uid: 'a', days: -3, people: [me, bob] }]), []).items;
    expect(item).toMatchObject({ title: null, people: [{ email: 'bob@acme.test', name: 'Bob Hill' }] });
  });

  it('follows meetings that repeat, with the ones that were moved or cancelled', () => {
    const bob = invited('bob@acme.test');
    const start = at(-28);
    const weekly = { uid: 'w', days: -28, title: 'Weekly', people: [me, bob], more: ['RRULE:FREQ=WEEKLY;COUNT=4', `EXDATE:${stamp(at(-21))}`] };
    const moved = { uid: 'w', days: -13, title: 'Moved', people: [me, bob], more: [`RECURRENCE-ID:${stamp(at(-14))}`] };
    const { items } = parseCalendar(calendar('zen@firm.test', [weekly, moved]), []);
    expect(items.map((i) => [i.title, Math.round((i.starts_at.getTime() - start.getTime()) / DAY)])).toEqual([['Weekly', 0], ['Moved', 15], ['Weekly', 21]]);
    expect(new Set(items.map((i) => i.key)).size).toBe(3);
  });

  it('leaves out rules that never end their search', () => {
    expect(titles([{ uid: 'x', days: -3, people: [me, invited('bob@acme.test')], more: ['RRULE:FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30'] }])).toEqual([]);
    expect(titles([{ uid: 'x', days: -3, people: [me, invited('bob@acme.test')], more: ['RRULE:FREQ=SECONDLY;BYMONTH=2;BYMONTHDAY=30'] }])).toEqual([]);
  });

  it('takes whoever is at every meeting for the owner when nothing says who that is', () => {
    const events = Array.from({ length: 6 }, (_, i) => ({ uid: `${i}`, days: -i - 1, people: [me, invited(`p${i}@acme.test`)] }));
    expect(parseCalendar(calendar('Work', events), []).items.flatMap((i) => i.people.map((p) => p.email)).sort()).toEqual(events.map((_, i) => `p${i}@acme.test`));
  });

  it('says so when the link is not a calendar', () => {
    expect(() => parseCalendar('<html></html>', [])).toThrow('does not open a calendar');
  });
});

describe('links', () => {
  it('lead only to public addresses over https', async () => {
    for (const a of ['127.0.0.1', '10.1.2.3', '169.254.169.254', '192.168.1.1', '172.20.0.1', '100.64.0.1', '0.0.0.0', '224.0.0.1', '::1', 'fc00::1', 'fe80::1', '::ffff:10.0.0.1', '64:ff9b::a00:1', '2002:a00:1::1']) {
      expect([a, isPublicAddress(a)]).toEqual([a, false]);
    }
    for (const a of ['142.250.72.14', '2607:f8b0:4005:80a::200e']) expect([a, isPublicAddress(a)]).toEqual([a, true]);
    expect(checkLink('webcal://p01.example.com/x').href).toBe('https://p01.example.com/x');
    for (const link of ['http://example.com/a.ics', 'https://127.0.0.1/a', 'https://[::1]/a', 'https://2130706433/a', 'https://example.com:8443/a', 'file:///etc/passwd', 'nope']) expect(() => checkLink(link)).toThrow();
    await expect(readLink('https://localhost/a.ics')).rejects.toThrow('private network');
  });
});

describe('a connected calendar', () => {
  const t = setupApp({ env: 'dev' });
  const tag = `${process.pid}`;
  const firm = `acme${tag}.test`;
  const [bobMail, eveMail, pubMail] = [`bob@${firm}`, `eve@other${tag}.test`, `pat@pub${tag}.test`];
  const files = new Map<string, string>();
  let web: Server;
  let base: string;
  type Who = { id: string; auth: Record<string, string> };
  let zen: Who;
  let ann: Who;
  let mia: Who;
  let bob: string;
  let acme: string;
  let id: string;

  async function account(name: string, role: GraphRole): Promise<Who> {
    const who = `${name}_${tag}`;
    const r = await t.post('/v0/admin/users', { id: who, name, role }, { authorization: `Bearer ${ADMIN}` });
    return { id: who, auth: { authorization: `Bearer ${r.body.token}` } };
  }
  async function ok<T = any>(r: Promise<{ status: number; body: T }>, status = 200): Promise<T> {
    const { status: got, body } = await r;
    expect([got, body]).toEqual([status, body]);
    return body;
  }
  const panel = (entry: string, who = ann, space = 'team') => ok(t.get(`/v0/crm/${space}/entries/${entry}`, who.auth));
  const mine = invited(`zen@firm${tag}.test`);
  const events: Ev[] = [
    { uid: `one${tag}`, days: -10, title: 'Secret raise', people: [mine, invited(bobMail, 'Bob Hill')] },
    { uid: `two${tag}`, days: -2, title: 'Dinner', people: [mine, invited(bobMail), invited(eveMail, 'Eve Moss')] },
    { uid: `three${tag}`, days: 3, title: 'Board', people: [mine, invited(bobMail)] },
    { uid: `four${tag}`, days: -1, title: 'Coffee', people: [mine, invited(pubMail, 'Pat P')] },
  ];

  beforeAll(async () => {
    web = createServer((req, res) => {
      const body = files.get(req.url!);
      res.statusCode = body ? 200 : 404;
      res.end(body);
    });
    await new Promise<void>((done) => web.listen(0, '127.0.0.1', done));
    base = `http://127.0.0.1:${(web.address() as AddressInfo).port}`;
    [zen, ann, mia] = [await account('zenc', 'editor'), await account('annc', 'editor'), await account('miac', 'member')];
    bob = (await ok(t.post('/v0/crm/team/entries', { kind: 'person', name: 'Bob Hill', keys: { email: bobMail } }, ann.auth), 201)).id;
    acme = (await ok(t.post('/v0/crm/team/entries', { kind: 'company', name: 'Acme', keys: { domain: firm } }, ann.auth), 201)).id;
    files.set('/zen.ics', calendar(`zen@firm${tag}.test`, events));
  });
  afterAll(() => web.close());

  it('is for the team, and says what is wrong with a link', async () => {
    expect((await t.post('/v0/connections', { type: 'calendar', link: `${base}/zen.ics` }, mia.auth)).status).toBe(403);
    const refused = await t.post('/v0/connections', { type: 'calendar', link: `${base}/gone.ics` }, zen.auth);
    expect([refused.status, JSON.stringify(refused.body)]).toEqual([400, expect.stringContaining('does not open a calendar')]);
    files.set('/bare.ics', calendar('x', [{ uid: 'q', days: -1, people: [] }]));
    expect(JSON.stringify((await t.post('/v0/connections', { type: 'calendar', link: `${base}/bare.ics` }, zen.auth)).body)).toContain('does not say who was at your meetings');
    expect(await ok(t.get('/v0/connections', zen.auth))).toEqual({ connections: [] });
  });

  it('tells the team who and when, and only its owner the title', async () => {
    const made = await ok(t.post('/v0/connections', { type: 'calendar', link: `${base}/zen.ics` }, zen.auth), 201);
    id = made.id;
    expect(made).toMatchObject({ type: 'calendar', share: 'when', error: null, meetings: 3 });
    expect(JSON.stringify(made)).not.toContain('zen.ics');
    const seen = await panel(bob);
    expect(seen.meetings.map((m: any) => [m.title, m.own_title, m.who])).toEqual([[null, null, [zen.id]], [null, null, [zen.id]], [null, null, [zen.id]]]);
    expect(seen.last_touch).toMatchObject({ by: zen.id, at: at(-2).toISOString() });
    expect(seen.known_by).toEqual([expect.objectContaining({ account: zen.id, touches: 2 })]);
    expect(JSON.stringify(seen)).not.toMatch(/Secret|Dinner|Board/);
    expect((await panel(acme)).meetings).toHaveLength(3);
    expect((await panel(bob, zen)).meetings.map((m: any) => m.own_title)).toEqual(['Board', 'Dinner', 'Secret raise']);
    expect((await panel(bob, { ...zen, auth: { ...zen.auth, 'x-rebox-see': 'team' } })).meetings.map((m: any) => m.own_title)).toEqual([null, null, null]);
    expect((await panel(bob, zen, 'me')).meetings).toEqual([]);
  });

  it('is nobody else’s to see or change', async () => {
    expect(await ok(t.get('/v0/connections', ann.auth))).toEqual({ connections: [] });
    for (const call of [t.patch(`/v0/connections/${id}`, { share: 'title' }, ann.auth), t.del(`/v0/connections/${id}`, ann.auth), t.post(`/v0/connections/${id}/sync`, {}, ann.auth), t.get(`/v0/connections/${id}/people`, ann.auth), t.post(`/v0/connections/${id}/people`, { emails: [eveMail] }, ann.auth)]) {
      expect((await call).status).toBe(404);
    }
  });

  it('is out of sight while its owner sees what the team sees', async () => {
    const asTeam = { ...zen.auth, 'x-rebox-see': 'team' };
    for (const call of [t.get('/v0/connections', asTeam), t.get(`/v0/connections/${id}/people`, asTeam), t.del(`/v0/connections/${id}`, asTeam)]) {
      expect((await call).status).toBe(403);
    }
    expect((await ok(t.get('/v0/connections', zen.auth))).connections).toHaveLength(1);
  });

  it('shares titles, or nothing, when its owner says so', async () => {
    await ok(t.patch(`/v0/connections/${id}`, { share: 'title' }, zen.auth));
    expect((await panel(bob)).meetings.map((m: any) => m.title)).toEqual(['Board', 'Dinner', 'Secret raise']);
    await ok(t.patch(`/v0/connections/${id}`, { share: 'me' }, zen.auth));
    expect(await panel(bob)).toMatchObject({ meetings: [], known_by: [], last_touch: null });
    await ok(t.patch(`/v0/connections/${id}`, { share: 'when' }, zen.auth));
    expect((await panel(bob)).meetings).toHaveLength(3);
  });

  it('lists people who are not in the space yet, and adds them with their meetings', async () => {
    const { people } = await ok(t.get(`/v0/connections/${id}/people`, zen.auth));
    expect(people.map((p: any) => [p.email, p.name, p.times])).toEqual([[pubMail, 'Pat P', 1], [eveMail, 'Eve Moss', 1]]);
    expect(await ok(t.post(`/v0/connections/${id}/people`, { emails: [eveMail] }, zen.auth))).toEqual({ added: 1 });
    expect((await ok(t.get(`/v0/connections/${id}/people`, zen.auth))).people).toHaveLength(1);
    const [eve] = (await ok(t.get('/v0/crm/team/activity', ann.auth))).events;
    expect(eve).toMatchObject({ actor: zen.id, verb: 'created', entity: { name: 'Eve Moss' } });
    expect((await panel(eve.entity.id)).meetings).toHaveLength(1);
  });

  it('never lets what someone keeps to themselves decide what the team is told', async () => {
    // Zen privately knows that this address is Cal's; the team only knows Cal by name.
    const cal = (await ok(t.post('/v0/crm/me/entries', { kind: 'person', name: 'Cal Own', keys: { email: pubMail } }, zen.auth), 201)).id;
    const { people } = await ok(t.get(`/v0/connections/${id}/people`, zen.auth));
    expect(people).toEqual([expect.objectContaining({ email: pubMail, entity: null })]);
    await ok(t.post(`/v0/connections/${id}/people`, { emails: [pubMail] }, zen.auth));
    const activity = JSON.stringify(await ok(t.get('/v0/crm/team/activity', ann.auth)));
    expect(activity).toContain('Pat P');
    expect(activity).not.toContain('Cal Own');
    expect(activity).not.toContain(cal);
  });

  it('withholds an ambiguous personal meeting and keeps a unique company match', async () => {
    const other = (await ok(t.post('/v0/crm/team/entries', { kind: 'person', name: 'Another Bob' }, ann.auth), 201)).id;
    await t.owner`insert into claim(layer_id,subject,predicate,value,source_ref)
      select layer_id, ${other}, predicate, value, 'calendar-duplicate' from claim where subject=${bob} and predicate='email'`;
    try {
      await ok(t.post(`/v0/connections/${id}/sync`, {}, zen.auth));
      expect((await panel(bob)).meetings).toEqual([]);
      expect((await panel(other)).meetings).toEqual([]);
      expect((await panel(acme)).meetings).toHaveLength(3);
      const { people } = await ok(t.get(`/v0/connections/${id}/people`, zen.auth));
      expect(people.some((p: { email: string }) => p.email === bobMail)).toBe(false);
    } finally {
      await t.owner`delete from claim where subject=${other} and source_ref='calendar-duplicate'`;
    }
  });

  it('is read again when it is due: what left the calendar goes', async () => {
    files.set('/zen.ics', calendar(`zen@firm${tag}.test`, events.slice(0, 1)));
    await t.owner`update crm_connection set next_at = now() - interval '1 minute' where id = ${id}`;
    const deps = connectDeps(t.deps);
    expect(await syncDue(deps)).toBeGreaterThanOrEqual(1);
    expect((await panel(bob)).meetings).toHaveLength(1);
    expect((await panel(bob)).last_touch.at).toBe(at(-10).toISOString());
    files.delete('/zen.ics');
    expect(await ok(t.post(`/v0/connections/${id}/sync`, {}, zen.auth))).toMatchObject({ error: expect.stringContaining('does not open a calendar'), meetings: 1 });
  });

  it('takes everything with it when it goes, also for someone who has left the team', async () => {
    await t.owner`update account set role = 'member' where id = ${zen.id}`;
    expect((await t.post(`/v0/connections/${id}/sync`, {}, zen.auth)).status).toBe(403);
    await ok(t.del(`/v0/connections/${id}`, zen.auth));
    expect(await panel(bob)).toMatchObject({ meetings: [], known_by: [], last_touch: null });
    const [left] = await t.owner`select (select count(*) from crm_connection_item where connection_id = ${id})::int + (select count(*) from crm_meeting where connection_id = ${id})::int as n`;
    expect(left!.n).toBe(0);
  });
});
