/**
 * What a sentence may mean, from its words alone. Every word has to be accounted for: a sentence with
 * anything left over has no reading, so no wish is dropped without saying so. Nothing here knows the graph.
 */
import type { Known } from './known.js';

/** What goes in an input: a name or a choice still to be looked up, a value, or what to ask instead. */
export type Slot = { name: string } | { choice: string } | { value: string | number } | { ask: string };
export interface Reading {
  known: Known;
  slots: Record<string, Slot>;
  /** What was taken for granted. */
  notes: string[];
  /** Says that one thing came after the other, which no question can check. */
  sequence?: true;
  /** Close, but not what was asked: why, and other words to offer. */
  instead?: { message: string; try: string[] };
  /** Only a reading when the choice is one of the options. */
  strict?: true;
}

const quote = (name: string) => `"${name}"`;
const show = (s?: Slot) => (s && 'name' in s ? s.name : s && 'value' in s ? String(s.value) : '');

// ── Years ──

interface When {
  since: Slot;
  until: Slot;
  notes: string[];
}
const YEAR = '([1-9]\\d{3})';
const MONTH = '(?:jan|feb|mar|apr|may|june?|july?|aug|sept?|oct|nov|dec)[a-z]*';

/** The years that words such as `since 2021` stand for. Null when they are not about time. */
export function readYears(text: string, thisYear: number): When | null {
  const t = text.trim().replace(/^[,(]\s*|\)$/g, '');
  const is = (pattern: string) => new RegExp(`^(?:${pattern})$`, 'i').exec(t);
  const both = (ask: string): When => ({ since: { ask }, until: { ask }, notes: [] });
  const range = (from: number, to: number, ...notes: string[]): When =>
    from > to ? both(`The years ${from} to ${to} run backwards.`) : { since: { value: from }, until: { value: to }, notes };
  let m;
  if ((m = is(`(?:in |during )?${YEAR}`))) return range(+m[1]!, +m[1]!);
  if ((m = is(`(?:in |from |between )?${YEAR}(?: ?[-–—] ?| to | and | until | through | till )${YEAR}`))) return range(+m[1]!, +m[2]!);
  if ((m = is(`(?:since|from) ${YEAR}(?: on| onwards?)?`))) {
    return +m[1]! > thisYear ? both(`${m[1]} is still to come.`) : range(+m[1]!, thisYear, `“${t}” runs until this year, ${thisYear}.`);
  }
  if ((m = is(`after ${YEAR}`))) {
    const from = +m[1]! + 1;
    return from > thisYear ? both(`There is no whole year after ${m[1]} yet.`) : range(from, thisYear, `“${t}” starts in ${from} and runs until this year, ${thisYear}.`);
  }
  if ((m = is(`(before|until|till|by|up to) ${YEAR}`))) {
    const to = +m[2]! - (m[1]!.toLowerCase() === 'before' ? 1 : 0);
    return { since: { ask: `“${t}” does not say from which year.` }, until: { value: to }, notes: [`“${t}” ends with ${to}.`] };
  }
  if (is(`(?:in |since |after |before |until |by |from )?(?:early |mid |late )?(?:\\d{1,2} )?${MONTH}(?: \\d{1,2},?)?(?: ${YEAR})?|(?:in |since |after |before |on )?\\d{4}[-/]\\d{1,2}(?:[-/]\\d{1,2})?`)) {
    return both(`This question goes by whole years, so it cannot use “${t}”.`);
  }
  if (is("(?:in |since |after |before |from )?(?:['’]\\d\\d|\\d\\d)")) return both(`Write the year in “${t}” in full.`);
  if (
    is(
      '(?:recently|lately|nowadays|this year|last year|next year|(?:in )?recent years|(?:in |over |during |within )?(?:the )?(?:last|past) (?:(?:few|couple of|\\w+) )?(?:years?|decades?|months?)|(?:in |during )?the (?:early |mid |late )?(?:\\d{4}|\\d\\d)s)',
    )
  ) {
    return both(`“${t}” names no year.`);
  }
  return null;
}

// ── Founders ──

const PAST = '(?:former|past|previous|ex)[ -]+';
const STAFF = '(?:employees|staff|people|workers|members)';
const AREA = '(?:software|hardware|product|staff|senior|junior|founding|principal|lead|data|design|research|sales|marketing|mechanical|electrical|machine learning)';
const ROLE = `(?:${AREA} )*(?:engineer|manager|designer|recruiter|developer|scientist|researcher|analyst|director|executive|lawyer|marketer|cto|ceo|cfo|coo|vp)s?`;
const WHO = '(?:(?:people|persons|those|anyone|anybody|everyone|everybody|someone|somebody|founders) )?(?:who|that)';
const WORKED = '(?:used to work|worked|have worked|has worked|were employed|was employed)';
const COMPANY = '(?:(?:an?|their own|his own|her own|another|new|some|any) )*(?:compan(?:y|ies)|start-?ups?|business(?:es)?|something)';
const NO_ROLE = 'The job title is missing, which this question needs when it names years.';
const NO_YEARS = 'This question needs the years in which they founded it.';

const one = (role: string) => role.trim().toLowerCase().replace(/^an? /, '').replace(/s$/, '');

interface Job {
  employer: string;
  role?: string;
  /** Said to have left, in so many words. */
  left?: true;
  /** Not said to have ended. */
  open?: true;
}

/** Each way to split `Halyard Data product managers` into an employer and a job. */
function employerAndRole(text: string): Job[] {
  const words = text.split(' ');
  return words.slice(1).flatMap((_, i) => {
    const role = words.slice(i + 1).join(' ');
    return new RegExp(`^${ROLE}$`, 'i').test(role) ? [{ employer: words.slice(0, i + 1).join(' '), role }] : [];
  });
}

function readJob(text: string): Job[] {
  const t = text.replace(/^(?:(?:which|what|who are|the|any|all) )+(?=.)/i, '');
  const is = (pattern: string) => new RegExp(`^(?:${pattern})$`, 'i').exec(t);
  let m;
  if ((m = is(`${PAST}${STAFF} (?:at|of|from) (.+)`))) return [{ employer: m[1]! }];
  if ((m = is(`${PAST}(${ROLE}) (?:at|of|from|for) (.+)`))) return [{ employer: m[2]!, role: m[1]! }];
  if ((m = is(`${PAST}(.+) ${STAFF}`)) || (m = is('(.+) alumni')) || (m = is('(?:alumni|people) (?:of|from) (.+)'))) return [{ employer: m[1]! }];
  if ((m = is(`${PAST}(.+)`))) return employerAndRole(m[1]!);
  if ((m = is(`${WHO} ${WORKED} (?:at|for) (.+)`))) return [{ employer: m[1]! }];
  if ((m = is(`(${ROLE}) (?:who|that) ${WORKED} (?:at|for) (.+)`))) return [{ employer: m[2]!, role: m[1]! }];
  if ((m = is(`${WHO} (?:used to be|used to work as|worked as|were|was) ((?:\\S+ ){0,3}\\S+?) (?:at|for) (.+)`))) return [{ employer: m[2]!, role: m[1]! }];
  if ((m = is(`${WHO} (?:left|quit) (.+)`))) return [{ employer: m[1]!, left: true }];
  return employerAndRole(t).map((j) => ({ ...j, open: true }));
}

function founders(jobs: Job[], when: When | null, sequence: boolean): Reading[] {
  return jobs.map(({ employer, role, open }): Reading => {
    const slots: Record<string, Slot> = { employer: { name: employer } };
    const notes = ['Only jobs that have ended count. The company may have been founded before that: Rebox does not compare the two dates.'];
    const known = role || when ? 'former_role_founders' : 'alumni_founders';
    if (known === 'former_role_founders') {
      slots.role = role ? { value: one(role) } : { ask: NO_ROLE };
      slots.since = when?.since ?? { ask: NO_YEARS };
      slots.until = when?.until ?? { ask: NO_YEARS };
      if (role) notes.unshift(`Any job title with “${one(role)}” in it counts.`);
      notes.unshift(...(when?.notes ?? []));
    }
    const [since, until] = [show(slots.since), show(slots.until)];
    const again = known === 'alumni_founders' ? `Founders who used to work at ${quote(employer)}` : `Former ${role ? one(role) + 's' : STAFF} at ${quote(employer)} who founded companies${since && until ? ` from ${since} to ${until}` : ''}`;
    return {
      known,
      slots,
      notes,
      ...(sequence ? { sequence: true, instead: { message: '', try: [again] } } : open ? { instead: { message: 'This question only covers jobs that have ended.', try: [again] } } : {}),
    };
  });
}

function readFounders(t: string, thisYear: number): Reading[] {
  const mafia = /^(?:the )?(.+) mafia$/i.exec(t);
  if (mafia) return founders([{ employer: mafia[1]! }], null, false);
  // "Founders who used to work at …"
  let m = /^(?:(?:which|the|all|any) )?founders ((?:who|that) .+|from .+)$/i.exec(t);
  if (m) return founders(readJob(m[1]!.replace(/^from /i, 'people from ')).filter((j) => !j.open), null, false);
  // "… founded a company …", whatever comes before and after
  m = new RegExp(`^(.+?)(?:,? (who|that|and|have|has|also|recently|lately|then|later|subsequently|afterwards|went on to))* (?:co-?)?(?:founded|found|started|start|launched)(?: ${COMPANY})?(?:,? (.+))?$`, 'i').exec(t);
  if (!m) return [];
  const verb = t.slice(m[1]!.length);
  const between = new RegExp('^(?:,? (?:who|that|and|have|has|also|recently|lately|then|later|subsequently|afterwards|went on to))*', 'i').exec(verb)![0].toLowerCase();
  let rest = m[3] ?? '';
  let sequence = /then|later|subsequently|afterwards|went on to/.test(between);
  const after = /^(.*?) ?\b(?:after|since) (?:leaving|quitting|departing|they left|they had left|they quit|their time|working)(?: (?:there|it|the company|at|for))*(?: (.+))?$/i.exec(rest);
  let named: string | undefined;
  if (after) {
    sequence = true;
    rest = after[1]!;
    named = after[2];
  }
  const early = /recently|lately/.exec(between)?.[0];
  const when = rest ? readYears(rest, thisYear) : early ? readYears(early, thisYear) : null;
  if ((rest && !when) || (rest && early)) return [];
  let jobs: Job[];
  if (named) {
    const role = new RegExp(`^(?:(?:which|the) )?(?:${PAST})?(?:(${ROLE})|people|who|those)(?: who| that)?$`, 'i').exec(m[1]!);
    jobs = role ? [{ employer: named, ...(role[1] ? { role: role[1] } : {}) }] : [];
  } else {
    jobs = readJob(m[1]!);
  }
  // "Who left X and founded Y" tells a story in order.
  return founders(jobs, when, sequence || jobs.some((j) => j.left));
}

// ── Investors ──

const FIRMS = '(?:(?:vc|venture|venture capital|investment) firms|vcs|venture capitalists|firms)';
const PEOPLE = '(?:people|angels|angel investors|individuals)';
const BACKERS = `(${FIRMS}|funds|${PEOPLE}|investors)`;

function investorReadings(who: string, text: string, thisYear: number, strict: boolean): Reading[] {
  const words = text.split(' ');
  const splits = words.flatMap((_, i) => {
    const when = i ? readYears(words.slice(i).join(' '), thisYear) : null;
    return when ? [{ stage: words.slice(0, i).join(' '), when }] : [];
  });
  const { stage: said, when } = splits[0] ?? { stage: text, when: null };
  const stage = said.replace(/^the /i, '').replace(/(?:[ -]stage)?(?: (?:funding )?(?:rounds?|deals?|che(?:ck|que)s?|companies|start-?ups?|stage))?$/i, '');
  const is = (pattern: string) => new RegExp(`^${pattern}$`, 'i').test(who);
  const known: Known = is(FIRMS) || is('investors|who') ? (when ? 'stage_firms_in_years' : 'stage_firms') : is('funds') ? 'stage_funds' : 'stage_people';
  const slots: Record<string, Slot> = { stage: stage ? { choice: stage } : { ask: 'The stage is missing.' } };
  const reading: Reading = { known, slots, notes: [], ...(strict ? { strict: true } : {}) };
  if (known === 'stage_firms' || known === 'stage_firms_in_years') reading.notes.push('A firm counts when it led or joined such a round, itself or through a fund it manages.');
  const [since, until] = when ? [show(when.since), show(when.until)] : ['', ''];
  const years = since && until ? ` from ${since} to ${until}` : '';
  if (when) {
    reading.notes.push(...when.notes);
    if (known === 'stage_firms_in_years') Object.assign(slots, { since: when.since, until: when.until });
    else reading.instead = { message: 'Only firms can be asked about by year.', try: [`Which firms invested at ${stage}${years}?`] };
  }
  if (is('investors') || is('who')) {
    reading.instead = {
      message: 'Investors can be firms, the funds they manage, or people. Each is a question of its own.',
      try: when ? [`Which firms invested at ${stage}${years}?`] : ['firms', 'funds', 'people'].map((x) => `Which ${x} invest at ${stage}?`),
    };
  }
  return [reading];
}

function readInvestors(t: string, thisYear: number): Reading[] {
  let m = new RegExp(`^(?:(?:which|what|the|all|any) )?(${BACKERS}|who) (?:(?:that|who|which|have|has|do|also) )*(?:invest(?:s|ed|ing)?|back(?:s|ed)?|took part|take part)(?: in| at)?(?: (.+))?$`, 'i').exec(t);
  if (m) return investorReadings(m[1]!, m[3] ?? '', thisYear, false);
  // "do seed rounds", "write seed checks"
  m = new RegExp(`^(?:(?:which|what|the|all|any) )?(${BACKERS}|who) (?:do|does|did|writes?|wrote|are|is)(?: in| at)? (.+? (?:rounds?|deals?|che(?:ck|que)s?|stage)(?: .+)?)$`, 'i').exec(t);
  if (m) return investorReadings(m[1]!, m[3]!, thisYear, true);
  m = new RegExp(`^(?:(?:which|the|all|any) )?${BACKERS} (?:in|at) (.+)$`, 'i').exec(t);
  if (m) return investorReadings(m[1]!, m[2]!, thisYear, true);
  m = new RegExp(`^(?:(?:which|the|all|any) )?(.+?) ${BACKERS}(?: (.+))?$`, 'i').exec(t);
  return m && (!m[3] || readYears(m[3], thisYear)) ? investorReadings(m[2]!, [m[1], m[3]].filter(Boolean).join(' '), thisYear, true) : [];
}

// ── Themes ──

const ALL_WORKS = '(?:works|books and poems|poems and books|books or poems|literature|texts|pieces)';
const SOME_WORKS = '(?:books|novels|poems|poetry)';

function readThemes(said: string): Reading[] {
  const t = said.replace(/^(?:what (?:has been|was|is) written|what (?:should|can|could) i read|anything(?: to read)?|something to read) (?=about |on )/i, 'what is ');
  const m = new RegExp(`^(?:(?:which|what|the|all|any) )?(?:(${ALL_WORKS}|${SOME_WORKS}) )?(?:(?:that|which|are|is) )*(explor(?:es?|ing)|about|on|deal(?:s|ing)? with|discuss(?:es|ing)?|address(?:es|ing)?) (?:(?:the )?(?:themes?|topics?|ideas?|subjects?) of )?(.+)$`, 'i').exec(t);
  if (!m || (!m[1] && !/^what /i.test(t))) return [];
  const theme = m[3]!;
  const some = m[1] && new RegExp(`^${SOME_WORKS}$`, 'i').test(m[1]);
  return [
    {
      known: 'works_by_theme',
      slots: { theme: { name: theme } },
      notes: ['Books and poems both count, and a theme is what somebody read in a work.'],
      ...(some ? { instead: { message: `This question finds books and poems together, not ${m[1]!.toLowerCase()} alone.`, try: [`Which works explore ${quote(theme)}?`] } } : {}),
    },
  ];
}

// ── What two entries share ──

/** Each way to split `Pride and Prejudice and The Raven` in two. */
function pairs(text: string, by = 'and'): [string, string][] {
  const parts = text.split(new RegExp(` ${by} `, 'i'));
  const cuts = parts.slice(1, 7).map((_, i): [string, string] => [parts.slice(0, i + 1).join(' and '), parts.slice(i + 1).join(' and ')]);
  return cuts.filter((c) => c.every((x) => x.trim() && x.split('"').length % 2 === 1));
}

function readPairs(t: string): Reading[] {
  const is = (pattern: string) => new RegExp(`^(?:${pattern})$`, 'i').exec(t)?.slice(1).find((x) => x !== undefined);
  const make = (known: Known, [a, b]: [string, string], inputs: [string, string], ...notes: string[]): Reading => ({ known, slots: { [inputs[0]]: { name: a }, [inputs[1]]: { name: b } }, notes });
  const people: [string, string] = ['left', 'right'];
  let x;
  if ((x = is('(?:which|what) (?:compan(?:y|ies)|employers) (?:connects?|links?|joins?) (.+)|(?:(?:which|what) )?compan(?:y|ies) (?:do|did|does|that) (.+) (?:share|have in common)'))) {
    return pairs(x).map((p) => make('shared_companies', p, people, 'A company counts when each of them worked there or founded it, at any time.'));
  }
  if ((x = is('(?:who|which people) do (.+) both know|(?:mutual|shared|common) (?:contacts|connections) (?:of|between|for) (.+)'))) {
    return pairs(x).map((p) => make('shared_contacts', p, people));
  }
  const ways = (list: [string, string][]) => list.flatMap((p) => [make('theme_between_works', p, ['from', 'to'], 'This follows themes only.'), make('connection_path', p, ['start', 'target'], 'This follows contacts, jobs and companies founded.')]);
  if ((x = is('what (?:connects|links) (.+)|(?:what is the |is there an? |is there any |the )?(?:connection|link) between (.+)|how (?:are|is) (.+) (?:connected|related|linked)(?: to each other)?'))) return ways([...pairs(x), ...pairs(x, 'to')]);
  const to = /^how is (.+) (?:connected|related|linked) to (.+)$/i.exec(t);
  if (to) return ways([[to[1]!, to[2]!]]);
  if ((x = is('what (?:themes? )?(?:do|does) (.+) (?:share|have in common)'))) {
    const themes = /^what themes? /i.test(t);
    return pairs(x).flatMap((p) => {
      const [a, b] = p.map(quote);
      return [
        { ...make('theme_between_works', p, ['from', 'to']), instead: { message: 'There is no question for what two works share, only for how themes lead from one to the other.', try: [`How is ${a} connected to ${b}?`] } },
        ...(themes ? [] : [{ ...make('shared_companies', p, people), instead: { message: 'Two people can share companies or contacts. Each is a question of its own.', try: [`Which companies do ${a} and ${b} share?`, `Who do ${a} and ${b} both know?`] } }]),
      ];
    });
  }
  return [];
}

/** The same words without politeness, typographic quotes and the last question mark. */
export const tidy = (text: string) =>
  text
    .normalize('NFC')
    .replace(/[“”„«»]/g, '"')
    .replace(/’/g, "'")
    .replace(/\bwho's\b/gi, 'who has')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[?.!\s]+$/, '')
    .replace(/^(?:(?:please|can you|could you|would you|i want to|i would like to|i'd like to) )*(?:(?:show|find|list|give|tell|see|get)(?: me)?(?: all)? )?(?:please )?/i, '')
    .replace(/^(?:(?:who|what|which) are (?:the |all the )?|(?:did|have) (?=any )|are there (?=\S))/i, '');

export function read(text: string, thisYear: number): Reading[] {
  const t = tidy(text);
  return [...readPairs(t), ...readFounders(t, thisYear), ...readInvestors(t, thisYear), ...readThemes(t)];
}

// ── What no question can do ──

export type Beyond = 'action' | 'sequence' | 'sort' | 'count' | 'exclude';
const BEYOND: [Beyond, RegExp][] = [
  ['action', /\b(?:e-?mail|message|text|contact|dm|call|invite|introduce|write to|reach out|send|notify|remind|post|publish|add|save|create|make|update|change|edit|merge|delete|remove|subscribe|follow|watch|share (?:it|this|them|these|the|with))\b/i],
  ['sequence', /\b(?:(?:after|before|since) (?:\w+ing|they|he|she|their)|then|later|subsequently|afterwards|went on to)\b/i],
  ['count', /\b(?:how many|how much|number of|count|average|total|percentage)\b/i],
  ['sort', /\b(?:sort(?:ed)?|order(?:ed)? by|rank(?:ed)?|top|most|biggest|largest|best|newest|latest|oldest|first|last|highest|lowest|fewest|least|alphabetical(?:ly)?)\b/i],
  ['exclude', /\b(?:not|never|without|except|excluding|but no|nobody|isn't|aren't|didn't)\b/i],
];
/** What a sentence asks for that a question cannot do. Names, whether quoted or found, are not instructions. */
export function beyond(text: string, names: readonly string[] = []): Beyond | null {
  const rest = names.reduce((t, n) => t.split(n).join(' '), tidy(text)).replace(/"[^"]*"/g, ' ');
  return BEYOND.find(([, words]) => words.test(rest))?.[0] ?? null;
}
