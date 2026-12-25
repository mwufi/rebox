import { describe, expect, it } from 'vitest';
import type { Predicate } from '../src/api';
import type { Board, Card, Field, Pipeline } from '../src/crm/client';
import { moveCard } from '../src/crm/Board';
import { batches, parseCsv } from '../src/crm/csv';
import { readNew } from '../src/crm/FindEntry';
import { ageText, dayText, isOverdue, moneyText, parseAmount, today } from '../src/crm/format';
import { choicesFor, dateOrder, fittingKind, fittingPipeline, guessMapping, guessType } from '../src/crm/mapping';
import { FIRST_FIELD_TYPES, type FieldType } from '../src/crm/client';
import { FIELD_TYPES } from '../src/crm/Settings';
import { decodeRow, encodeRow, paramsToState, stateToQuery } from '../src/lib/queryState';
import { PREDICATES, PRED_INDEX, ref } from './fixtures';

const ALL_TYPES = FIELD_TYPES.map((t) => t.value);
const column = (name: string, ...cells: string[]) => ({ name, cells });
const DEALS: Pipeline = {
  id: 'deals', name: 'Deals', kind: 'company', position: 1, cards: 0,
  stages: [{ id: 's1', name: 'Sourced', color: 'slate', type: 'open' }, { id: 's2', name: 'Met', color: 'blue', type: 'open' }],
};
const SECTOR: Field = { id: 'sector', kind: 'company', pipeline_id: null, name: 'Sector', type: 'select', options: [], position: 1 };

describe('reading CSV files', () => {
  it('keeps commas, quotes and line breaks inside quotes, and drops empty lines and the byte order mark', () => {
    expect(parseCsv('\uFEFFName,Note\r\n"Acme, Inc","said ""yes""\nthen left"\r\n\r\nBolt,\r\n')).toEqual([['Name', 'Note'], ['Acme, Inc', 'said "yes"\nthen left'], ['Bolt', '']]);
  });

  it('takes semicolons and tabs too', () => {
    expect(parseCsv('a;b\n1,5;2')).toEqual([['a', 'b'], ['1,5', '2']]);
    expect(parseCsv('a\tb\n1\t2')).toEqual([['a', 'b'], ['1', '2']]);
  });

  it('sends rows in groups that are not too long or too heavy', () => {
    const rows = Array.from({ length: 1200 }, (_, i) => [String(i)]);
    expect(batches(rows).map((b) => [b.offset, b.rows.length])).toEqual([[0, 500], [500, 500], [1000, 200]]);
    expect(batches([['é'.repeat(60)], ['b'], ['c']], 500, 130).map((b) => b.offset)).toEqual([0, 1]);
  });
});

describe('guessing what columns are', () => {
  const guess = (kind: string, names: string[], pipeline: Pipeline | null = null, predicates: Predicate[] = PREDICATES) =>
    guessMapping(names.map((n) => column(n)), kind, choicesFor(kind, pipeline, [SECTOR], predicates));

  it('knows the names other tools use', () => {
    expect(guess('company', ['Company', 'Website', 'Status', 'Deal size', 'Lead', 'sector', 'Comments', 'Lunch'], DEALS)).toEqual([
      { to: 'name' }, { to: 'fact', predicate: 'website' }, { to: 'stage' }, { to: 'value' }, { to: 'owner' }, { to: 'field', field: 'sector' }, { to: 'note' }, null,
    ]);
  });

  it('reads a person with their company and title', () => {
    expect(guess('person', ['First name', 'Last name', 'Email address', 'Company', 'Job title'])).toEqual([
      { to: 'first_name' }, { to: 'last_name' }, { to: 'fact', predicate: 'email' }, { to: 'link', predicate: 'worked_at', by: 'name' }, null,
    ]);
  });

  it('knows an email column by what is in it, and uses each place once', () => {
    const mapping = guessMapping([column('Reach', 'a@x.example', 'b@y.example'), column('Name'), column('Name')], 'person', choicesFor('person', null, [], PREDICATES));
    expect(mapping).toEqual([{ to: 'fact', predicate: 'email' }, { to: 'name' }, null]);
  });

  it('offers stage and value only for a pipeline', () => {
    const labels = (p: Pipeline | null) => choicesFor('company', p, [], PREDICATES).map((c) => c.label);
    expect(labels(DEALS)).toContain('Stage');
    expect(labels(null)).not.toContain('Stage');
  });

  it('finds the pipeline whose stages a column holds', () => {
    const hiring: Pipeline = { ...DEALS, id: 'hiring', stages: [{ id: 'h1', name: 'Phone screen', color: 'slate', type: 'open' }] };
    const found = (...columns: Parameters<typeof fittingPipeline>[0]) => fittingPipeline(columns, [hiring, DEALS])?.id;
    expect(found(column('Company', 'Acme'), column('Deal stage', 'met', 'Sourced', 'Lost'))).toBe('deals');
    expect(found(column('Status', 'Phone screen'))).toBe('hiring');
    expect(found(column('Status', 'Active', 'Closed', 'Met'))).toBeUndefined();
    expect(found(column('Company', 'Met'), column('Status'))).toBeUndefined();
  });

  it('reads a library: the title is the name, and an author or a genre is a link', () => {
    const book = (id: string, subject_kinds: string[], object_kind: string | null, meta: Predicate['meta'] = {}): Predicate => ({ id, subject_kinds, object_kind, cardinality: 'many', meta });
    const library = [
      book('name', ['author', 'book', 'genre'], null),
      book('published', ['book'], null, { label: 'First published', value_type: 'int' }),
      book('translated', ['author'], 'book'),
      book('wrote', ['author'], 'book'),
      book('in_genre', ['book'], 'genre', { label: 'Genre' }),
      book('email', ['book'], null, { private: true }),
    ];
    const choices = choicesFor('book', null, [], library, true);
    expect(guessMapping(['Title', 'Author', 'Year', 'Genres', 'Email', 'Owner'].map((n) => column(n)), 'book', choices)).toEqual([
      { to: 'name' }, { to: 'link_from', predicate: 'wrote', kind: 'author', by: 'name' }, { to: 'fact', predicate: 'published' }, { to: 'link', predicate: 'in_genre', by: 'name' }, null, null,
    ]);
    expect(fittingKind(['Title', 'Author', 'Year'].map((n) => column(n)), ['author', 'book', 'genre'], library)).toBe('book');
    expect(fittingKind([column('Anything')], ['author', 'book'], library)).toBe('author');
    const editors = library.map((p) => (p.id === 'wrote' ? { ...p, id: 'edited' } : p));
    expect(guessMapping([column('Author')], 'book', choicesFor('book', null, [], editors, true))).toEqual([null]);
  });

  it('leaves out what the graph hides', () => {
    const hide = (id: string) => PREDICATES.map((p) => (p.id === id ? { ...p, meta: { ...p.meta, hidden: true } } : p));
    expect(guess('person', ['Name', 'Email address'], null, hide('email'))).toEqual([{ to: 'name' }, null]);
    expect(guess('person', ['Name', 'Company'], null, hide('worked_at'))).toEqual([{ to: 'name' }, null]);
  });

  it('picks the kind of a new field, of those the server has', () => {
    const type = (cells: string[], known: readonly FieldType[] = ALL_TYPES) => guessType(column('n', ...cells), known);
    expect(type(['12', '1,400'])).toBe('number');
    expect(type(['$1.2M', '$300k'])).toBe('currency');
    expect(type(['12%', '7.5 %'])).toBe('percent');
    expect(type(['2026-01-04', '3/4/2026'])).toBe('date');
    expect(type(['yes', 'No'])).toBe('checkbox');
    expect(type(Array(9).fill('Friend'))).toBe('select');
    expect(type(['one thing', 'another'])).toBe('text');
    expect(type(['ann@acme.example', 'bo@bolt.example'])).toBe('email');
    expect(type(['+1 415 555 0100', '(415) 555-0100'])).toBe('phone');
    expect(type(['2019-2020', '2021-2024'])).not.toBe('phone');
    expect([type(['12%'], FIRST_FIELD_TYPES), type(['ann@acme.example', 'bo@bolt.example'], FIRST_FIELD_TYPES)]).toEqual(['number', 'text']);
  });

  it('asks about 3/4 only when nothing in the file settles it', () => {
    expect(dateOrder([column('d', '3/4/2026')])).toBe('both');
    expect(dateOrder([column('d', '3/4/2026', '3/25/2026')])).toBe('mdy');
    expect(dateOrder([column('d', '3/4/2026', '25/3/2026')])).toBe('dmy');
    expect(dateOrder([column('d', '2026-03-04')])).toBeNull();
  });
});

describe('typing and reading values', () => {
  it('reads a web address, LinkedIn page or email as what identifies a new entry', () => {
    expect(readNew('https://www.Acme.example/about', 'company')).toEqual({ keys: { domain: 'acme.example' } });
    expect(readNew('Acme Labs', 'company')).toEqual({ name: 'Acme Labs' });
    expect(readNew('ruth@acme.example', 'person')).toEqual({ name: 'ruth', keys: { email: 'ruth@acme.example' } });
    expect(readNew('linkedin.com/in/ruth', 'person')).toEqual({ keys: { linkedin: 'linkedin.com/in/ruth' } });
  });

  it('reads and writes money', () => {
    expect(['$1.2M', '250k', '1,500', '2bn', '0.1', 'EUR 40', '12.5%'].map(parseAmount)).toEqual([1_200_000, 250_000, 1500, 2_000_000_000, 0.1, 40, 12.5]);
    expect(['lots', '', '1.2.3'].map(parseAmount)).toEqual([null, null, null]);
    expect(moneyText(1_250_000, 'USD', true)).toBe('$1.3M');
    expect(moneyText(1500.5, 'EUR')).toBe('€1,500.50');
  });

  it('says days the way people do', () => {
    expect([today(), today(1), today(-1)].map(dayText)).toEqual(['Today', 'Tomorrow', 'Yesterday']);
    expect(dayText('2001-02-03')).toBe('Feb 3, 2001');
    expect([isOverdue(today(-1)), isOverdue(today()), isOverdue(null)]).toEqual([true, false, false]);
    const now = Date.parse('2026-06-01T00:00:00Z');
    expect(['2026-05-31T12:00:00Z', '2026-05-29T00:00:00Z', '2026-05-01T00:00:00Z', '2026-01-01T00:00:00Z'].map((d) => ageText(d, now))).toEqual(['', '3d', '4w', '5mo']);
  });
});

describe('moving a card', () => {
  const card = (id: string, stage_id: string, value: number | null): Card => ({
    id, stage_id, value, pipeline_id: 'deals', entity: ref(`rbx:company:${id}`, id), title: null, owner: null, stage_since: '2026-01-01T00:00:00Z', created_by: 'ada', created_at: '2026-01-01T00:00:00Z', last_touch_at: null, next_task: null, values: {},
  });
  const board: Board = { pipeline: DEALS, stages: [{ id: 's1', count: 2, total: 30 }, { id: 's2', count: 1, total: 5 }], cards: [card('a', 's1', 10), card('b', 's1', 20), card('c', 's2', 5)] };
  const order = (b: Board) => b.cards.map((c) => `${c.id}:${c.stage_id}`);

  it('puts it before another card and carries its value to the new stage', () => {
    const after = moveCard(board, 'a', 's2', 'c');
    expect(order(after)).toEqual(['b:s1', 'a:s2', 'c:s2']);
    expect(after.stages).toEqual([{ id: 's1', count: 1, total: 20 }, { id: 's2', count: 2, total: 15 }]);
    expect(after.cards[1]!.stage_since).not.toBe('2026-01-01T00:00:00Z');
  });

  it('leaves totals and the time in the stage alone within a stage', () => {
    const after = moveCard(board, 'a', 's1', null);
    expect(order(after)).toEqual(['b:s1', 'c:s2', 'a:s1']);
    expect(after.stages).toEqual(board.stages);
    expect(after.cards[2]!.stage_since).toBe('2026-01-01T00:00:00Z');
  });

  it('does nothing when dropped on itself', () => expect(moveCard(board, 'a', 's1', 'a')).toBe(board));
});

describe('team filters in a link', () => {
  const where = (w: string) => stateToQuery(paramsToState(new URLSearchParams({ find: 'company', w })), PRED_INDEX, 50).where;

  it('round-trip', () => {
    const row = { type: 'crm', space: 'team', what: 'sector', op: 'contains', value: 'a ~ b' } as const;
    expect(decodeRow(encodeRow(row))).toEqual(row);
  });

  it('become questions for the server, and nothing until a value is chosen', () => {
    expect(where('crm~team~tracked~is')).toEqual([{ crm: { space: 'team', tracked: true } }]);
    expect(where('crm~team~pipelines~is~deals.s1')).toEqual([{ crm: { space: 'team', pipeline: 'deals', stages: ['s1'] } }]);
    expect(where('crm~team~owner')).toEqual([]);
  });
});
