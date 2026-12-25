/** Reads a calendar file (iCalendar, RFC 5545) into the meetings a person had with others. */
import { createHash } from 'node:crypto';
import ICAL from 'ical.js';
import { oneLine } from '../crm/util.js';
import { LinkError } from './fetch.js';

export interface Someone {
  email: string;
  name: string | null;
}

export interface Item {
  /** The same in the calendar of everyone who was invited, and says nothing about the meeting. */
  key: string;
  starts_at: Date;
  ends_at: Date;
  title: string | null;
  people: Someone[];
}

export interface Calendar {
  name: string | null;
  items: Item[];
  /** Whether anything in it says who was there; some links leave that out. */
  has_guests: boolean;
}

const DAY_MS = 86_400_000;
export const PAST_DAYS = 365;
const FUTURE_DAYS = 60;
/** More people than this is an audience, not a meeting. */
const MAX_PEOPLE = 25;
/** A daily event since 2013. */
const MAX_REPEATS = 5000;

/** Where anybody can have an address, so that it says nothing about who they work with. */
export const MAIL_HOSTS = new Set(['gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'yahoo.com', 'icloud.com', 'me.com', 'aol.com', 'proton.me', 'protonmail.com', 'gmx.de', 'web.de', 'qq.com', '163.com', 'mail.ru', 'naver.com']);

const EVENT = /^BEGIN:VEVENT\r?\n[\s\S]*?^END:VEVENT\r?$/gm;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** Google's addresses for rooms and shared calendars. */
const NOBODY = /@(resource|group)\.calendar\.google\.com$/;

/** `mine`: the addresses of whoever's calendar this is, when known. */
export function parseCalendar(text: string, mine: readonly string[], now = Date.now()): Calendar {
  if (!/^\uFEFF?\s*BEGIN:VCALENDAR/i.test(text)) throw new LinkError('This link does not open a calendar. Copy the one that ends in .ics.');
  const from = now - PAST_DAYS * DAY_MS;
  const to = now + FUTURE_DAYS * DAY_MS;
  // Most of a long calendar is old single events, and leaving those out first makes the rest fast.
  const since = new Date(from - DAY_MS).toISOString().slice(0, 10).replaceAll('-', '');
  const events = (text.match(EVENT) ?? []).filter((e) => /^(RRULE|RDATE|RECURRENCE-ID)/m.test(e) || (/^DTSTART[^:\r\n]*:(\d{8})/m.exec(e)?.[1] ?? '') >= since);
  let root: ICAL.Component;
  try {
    root = new ICAL.Component(ICAL.parse(text.replace(EVENT, '').replace(/^END:VCALENDAR/m, () => `${events.join('\r\n')}\r\nEND:VCALENDAR`)) as unknown[]);
  } catch {
    throw new LinkError('This calendar cannot be read.');
  }
  const name = (root.getFirstPropertyValue('x-wr-calname') as string | null)?.trim() || null;
  const byUid = new Map<string, ICAL.Component[]>();
  for (const c of root.getAllSubcomponents('vevent')) {
    const uid = String(c.getFirstPropertyValue('uid'));
    byUid.set(uid, [...(byUid.get(uid) ?? []), c]);
  }
  const items: Item[] = [];
  let has_guests = false;
  const add = (event: ICAL.Event, uid: string, start: ICAL.Time, end: ICAL.Time, at: ICAL.Time) => {
    const c = event.component;
    const starts_at = start.toJSDate();
    if (start.isDate || starts_at.getTime() < from || starts_at.getTime() > to) return;
    if (said(c, 'status') === 'CANCELLED' || ['PRIVATE', 'CONFIDENTIAL'].includes(said(c, 'class'))) return;
    const invited = c.getAllProperties('attendee');
    if (invited.length) has_guests = true;
    const me = [...mine, name?.toLowerCase()];
    if (invited.some((a) => me.includes(emailOf(a) ?? '') && declined(a))) return;
    const people = new Map<string, string | null>();
    for (const p of [...invited, ...c.getAllProperties('organizer')]) {
      const email = emailOf(p);
      if (!email || declined(p) || ['ROOM', 'RESOURCE', 'GROUP'].includes(param(p, 'cutype').toUpperCase())) continue;
      const called = line(param(p, 'cn'), 200);
      people.set(email, people.get(email) ?? (called?.includes('@') ? null : called));
    }
    if (people.size < 2 || people.size > MAX_PEOPLE) return;
    items.push({
      key: createHash('sha256').update(`${uid}\n${at.toJSDate().toISOString()}`).digest('hex').slice(0, 24),
      starts_at,
      ends_at: new Date(Math.max(starts_at.getTime(), end.toJSDate().getTime())),
      title: line(event.summary ?? '', 300),
      people: [...people].map(([email, name]) => ({ email, name })),
    });
  };
  for (const [uid, all] of byUid) {
    // One event nobody can make sense of must not hide the others.
    try {
      const main = all.find((c) => !c.hasProperty('recurrence-id'));
      const changed = all.filter((c) => c !== main);
      if (!main) {
        for (const c of changed) {
          const event = new ICAL.Event(c);
          add(event, uid, event.startDate, event.endDate, event.recurrenceId);
        }
        continue;
      }
      const event = new ICAL.Event(main, { exceptions: changed.map((c) => new ICAL.Event(c)) });
      if (!event.isRecurring()) {
        add(event, uid, event.startDate, event.endDate, event.startDate);
        continue;
      }
      if (!main.getAllProperties('rrule').every((r) => canRepeat(r.getFirstValue() as ICAL.Recur))) continue;
      const repeats = event.iterator();
      for (let n = 0, at = repeats.next(); at && n < MAX_REPEATS; n++, at = repeats.next()) {
        if (at.toJSDate().getTime() > to) break;
        if (at.toJSDate().getTime() < from) continue;
        const one = event.getOccurrenceDetails(at);
        add(one.item, uid, one.startDate, one.endDate, at);
      }
    } catch {
      continue;
    }
  }
  // Meetings inside the firm are nobody else’s business.
  const self = new Set([...mine, ...ownerOf(items, name)]);
  const firms = new Set([...self].map(hostOf).filter((h) => !MAIL_HOSTS.has(h)));
  return {
    name,
    has_guests,
    items: items.map((i) => ({ ...i, people: i.people.filter((p) => !self.has(p.email) && !firms.has(hostOf(p.email))) })).filter((i) => i.people.length > 0),
  };
}

/** By character, so that a cut never leaves half of one. */
const line = (text: string, max: number) => [...oneLine(text)].slice(0, max).join('') || null;
export const hostOf = (email: string) => email.split('@')[1] ?? '';
const param = (p: ICAL.Property, name: string) => String(p.getParameter(name) ?? '');
const said = (c: ICAL.Component, name: string) => String(c.getFirstPropertyValue(name) ?? '').toUpperCase();
const declined = (p: ICAL.Property) => param(p, 'partstat').toUpperCase() === 'DECLINED';

function emailOf(p: ICAL.Property): string | null {
  const email = String(p.getFirstValue()).replace(/^mailto:/i, '').trim().toLowerCase();
  return EMAIL.test(email) && email.length <= 254 && !NOBODY.test(email) ? email : null;
}

/** ical.js looks forever for a day that a daily rule never reaches, such as February 30. */
const canRepeat = (r: ICAL.Recur) => ['WEEKLY', 'MONTHLY', 'YEARLY'].includes(r.freq) || (r.freq === 'DAILY' && !r.parts.BYMONTH && !r.parts.BYMONTHDAY);

/** Google names a calendar after its owner's address. Otherwise the owner is whoever is at every meeting. */
function ownerOf(items: readonly Item[], name: string | null): string[] {
  if (name && EMAIL.test(name)) return [name.toLowerCase()];
  if (items.length < 5) return [];
  const [first, ...rest] = items;
  return first!.people.map((p) => p.email).filter((email) => rest.every((i) => i.people.some((p) => p.email === email)));
}
