/**
 * Turning a sentence into a question to look at (docs/TEMPLATES.md, "In ordinary words"). It reads names
 * under the caller's own view and runs nothing: what comes back is a proposal that a person looks at,
 * changes and asks, or the reason why there is none.
 */
import type { Tx } from '../db.js';
import type { GraphRequest } from '../graph/operations.js';
import { search, type SearchHit } from '../search.js';
import { bindQuestion } from '../templates/bind.js';
import type { Input, Template } from '../templates/format.js';
import { revisionOf } from '../templates/install.js';
import type { Vocab } from '../vocab.js';
import { available, type Available } from './known.js';
import { beyond, read, type Beyond, type Reading, type Slot } from './phrases.js';

export const MAX_ASK = 300;

interface Option {
  id: string;
  kind: string;
  name: string | null;
}
interface Need {
  input: string;
  message: string;
  /** Entries it could be. None of them is chosen. */
  options?: Option[];
}
interface Chosen {
  template: string;
  question: string;
  revision: string;
  values: Record<string, string | number>;
  assumptions: string[];
}
export type Draft =
  | ({ state: 'proposed'; request: GraphRequest } & Chosen)
  /** `needs` belong to the question named here. Without one, `try` has other words for what was asked. */
  | ({ state: 'clarify'; message: string; needs: Need[]; try: string[] } & Partial<Chosen>)
  | { state: 'unsupported'; reason: Beyond | 'not_installed' | 'unknown'; message: string; try: string[] };

const EXAMPLES = ['Founders who used to work at …', 'Which firms invest at Seed?', 'Which works explore …?', 'Which companies do … and … share?'];
const WHY: Record<Beyond, string> = {
  action: 'This only finds things to read. Nothing was sent, saved or changed.',
  sequence: 'Rebox cannot check that one thing happened after the other. The question below leaves the order out; compare the dates of each result yourself.',
  sort: 'The order of an answer is fixed, so it cannot be sorted or ranked this way.',
  count: 'This finds entries. It does not count or add up.',
  exclude: 'A question cannot leave something out.',
};

/** For comparing names: no case, accents or punctuation. */
const plain = (s: string) =>
  s
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
const PRONOUN = /^(?:i|me|my|myself|we|us|you|he|him|she|her|they|them|it|this|that|these|those)$/;
/** Names to look through. When there are more, one that fits may not be the only one. */
const LOOK = 50;
const OFFER = 6;

type Found = { id: string; name: string | null; exact: boolean } | { message: string; options: Option[]; fits: boolean };

/** An entry the caller can see with this name, or the ones it could be. */
async function findEntry(tx: Tx, said: string, input: Extract<Input, { type: 'entry' }>): Promise<Found> {
  const name = said.replace(/^[\s",]+|[\s",]+$/g, '');
  const what = input.kinds.join(' or ');
  const none = (message: string, options: Option[] = []): Found => ({ message, options, fits: false });
  if (PRONOUN.test(plain(name))) return none(`Write a name instead of “${name}”.`);
  if (!plain(name) || name.length > 200) return none(`Write the name of a ${what}.`);
  const hits: SearchHit[] = [];
  let cut = false;
  for (const kind of input.kinds) {
    const some = await search(tx, name, { kind, limit: LOOK });
    cut ||= some.length === LOOK;
    hits.push(...some);
  }
  const options = (list: SearchHit[]) => list.slice(0, OFFER).map((h): Option => ({ id: h.id, kind: h.kind, name: h.name }));
  const bare = (s: string) => plain(s).replace(/^the /, '');
  // Above 1 is a name written exactly so, which may be another name of the entry.
  const exact = hits.filter((h) => h.score > 1 || (h.name !== null && bare(h.name) === bare(name)));
  if (exact.length === 1) return { id: exact[0]!.id, name: exact[0]!.name, exact: true };
  if (exact.length) return { message: `${exact.length} entries are called “${name}”.`, options: options(exact), fits: true };
  const words = bare(name).split(' ');
  const fits = hits.filter((h) => h.name !== null && words.every((w) => plain(h.name!).split(' ').includes(w)));
  if (fits.length === 1 && !cut) return { id: fits[0]!.id, name: fits[0]!.name, exact: false };
  if (fits.length) return { message: `“${name}” could be more than one ${what}.`, options: options(fits), fits: true };
  return none(`No ${what} that you can see is called “${name}”.`, options(hits));
}

interface Tried {
  reading: Reading;
  at: Available;
  values: Chosen['values'];
  needs: Need[];
  notes: string[];
  exact: boolean;
  /** Names in the sentence that are names in the graph. */
  names: string[];
}

export async function draftQuestion(tx: Tx, text: string, templates: readonly Template[], vocab: Vocab, now = new Date()): Promise<Draft> {
  const readings = read(text, now.getUTCFullYear());
  const has = available(templates, vocab);
  const looked = new Map<string, Promise<Found>>();
  const find = (name: string, input: Extract<Input, { type: 'entry' }>) => {
    const key = JSON.stringify([name, input.kinds]);
    if (!looked.has(key)) looked.set(key, findEntry(tx, name, input));
    return looked.get(key)!;
  };

  async function attempt(reading: Reading): Promise<Tried | null> {
    const at = has.get(reading.known);
    if (!at) return null;
    const t: Tried = { reading, at, values: {}, needs: [], notes: [], exact: true, names: [] };
    for (const input of at.question.inputs) {
      const slot: Slot = reading.slots[input.id] ?? { ask: 'This is missing.' };
      const need = (message: string, options?: Option[]) => void t.needs.push({ input: input.id, message, ...(options ? { options } : {}) });
      if ('ask' in slot) need(slot.ask);
      else if ('value' in slot) t.values[input.id] = slot.value;
      else if ('choice' in slot) {
        if (input.type !== 'choice') return null;
        const option = input.options.find((o) => [o.value, o.label ?? o.value].some((x) => plain(x) === plain(slot.choice)));
        if (option) t.values[input.id] = option.value;
        else if (reading.strict) return null;
        else need(`“${slot.choice}” is not one of the choices.`);
      } else {
        if (input.type !== 'entry') return null;
        const found = await find(slot.name, input);
        if ('id' in found) {
          t.values[input.id] = found.id;
          t.exact &&= found.exact;
          t.names.push(slot.name);
          if (plain(found.name ?? '') !== plain(slot.name)) t.notes.push(`“${slot.name.replaceAll('"', '')}” was read as ${found.name ?? found.id}.`);
        } else {
          need(found.message, found.options);
          if (found.fits) t.names.push(slot.name);
        }
      }
    }
    return t;
  }

  const tried: Tried[] = [];
  for (const reading of readings) {
    const t = await attempt(reading);
    if (t) tried.push(t);
  }
  const chosen = (t: Tried): Chosen => ({
    template: t.at.template,
    question: t.at.question.id,
    revision: revisionOf(t.at.question),
    values: t.values,
    assumptions: [...t.notes, ...t.reading.notes],
  });
  const sequence = (t: Tried): Draft => ({ state: 'unsupported', reason: 'sequence', message: WHY.sequence, try: t.reading.instead?.try ?? [] });

  const complete = tried.filter((t) => !t.needs.length);
  const sure = complete.some((t) => t.exact) ? complete.filter((t) => t.exact) : complete;
  const same = (t: Tried) => JSON.stringify([t.at.question.id, t.values]);
  if (sure.length && sure.every((t) => same(t) === same(sure[0]!))) {
    const [t] = sure as [Tried];
    if (t.reading.sequence) return sequence(t);
    if (t.reading.instead) return { state: 'clarify', needs: [], ...t.reading.instead };
    const bound = bindQuestion(t.at.question, t.values, vocab);
    if (bound.ok) return { state: 'proposed', ...chosen(t), request: bound.request };
    const needs = bound.issues.map((i): Need => ({ input: i.path.replace(/^values\./, ''), message: `This ${i.message}.` }));
    for (const n of needs) delete t.values[n.input];
    return { state: 'clarify', message: 'One thing does not fit.', needs, try: [], ...chosen(t) };
  }
  if (sure.length) return { state: 'clarify', message: 'This can be read in more than one way. Put quotes around each name.', needs: [], try: [] };

  // A plain "after leaving" is said better by the reading that understood it than by the words alone.
  const ordered = tried.find((t) => t.reading.sequence);
  const wish = beyond(text, tried.flatMap((t) => t.names));
  if (ordered && (wish === 'sequence' || !wish)) return sequence(ordered);
  if (wish) return { state: 'unsupported', reason: wish, message: wish === 'sequence' ? 'Rebox cannot check that one thing happened after the other.' : WHY[wish], try: [] };

  // The fewest things to ask about, and rather one with entries to choose from.
  const [best] = tried.sort((a, b) => a.needs.length - b.needs.length || b.names.length - a.names.length);
  if (best) {
    return { state: 'clarify', message: best.needs.length === 1 ? 'One thing is not clear.' : `${best.needs.length} things are not clear.`, needs: best.needs, try: [], ...chosen(best) };
  }
  if (readings.some((r) => !has.has(r.known) && !r.strict)) {
    return { state: 'unsupported', reason: 'not_installed', message: 'This graph has no question for that yet. Whoever manages it can add one under Settings → Questions.', try: [] };
  }
  return { state: 'unsupported', reason: 'unknown', message: 'Rebox did not understand all of this, so it drafted nothing. These are ways to ask it knows:', try: EXAMPLES };
}
