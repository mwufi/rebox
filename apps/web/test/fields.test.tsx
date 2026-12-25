import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it } from 'vitest';
import { AppRoutes } from '../src/App';
import { createClient, type Predicate, type ServerCard } from '../src/api';
import { editable } from '../src/components/EditFact';
import { incomingLabel, roleOf } from '../src/lib/facts';
import { formatText, nameKinds, oneKind, pluralOf } from '../src/lib/format';
import { clearCache } from '../src/lib/hooks';
import { fieldsFor } from '../src/lib/kindTable';
import { attrPredicatesFor, stateToQuery } from '../src/lib/queryState';
import { HOME } from '../src/lib/servers';
import { ServerProvider } from '../src/lib/session';
import { fieldType, fieldTypes, idFor, kindIdFor, newField } from '../src/lib/vocabulary';
import { mockFetch } from './fixtures';

const attr = (id: string, kinds: string[], meta: Predicate['meta'] = {}): Predicate => ({ id, subject_kinds: kinds, object_kind: null, cardinality: 'one', meta: { filterable: true, value_type: 'text', ...meta } });

describe('what an owner types becomes vocabulary', () => {
  it('makes ids that are not taken, whatever the script', () => {
    expect(idFor('Länge (min)', [])).toBe('lange_min');
    expect(idFor('Genre', ['genre', 'genre_2'])).toBe('genre_3');
    expect(idFor('2nd edition', [])).toBe('field_2nd_edition');
    expect(idFor('日本', [])).toBe('field');
    expect(kindIdFor('Board game', [])).toBe('boardgame');
    expect(kindIdFor('List', ['list'])).toBe('listb');
    expect(kindIdFor('日本', ['kind'])).toMatch(/^kind[a-z]$/);
  });

  it('shares a field with another kind only when it holds the same thing', () => {
    const genre = attr('genre', ['book'], { label: 'Genre' });
    const ask = { kind: 'film', label: 'genre', type: 'text' as const, options: [], to: '*' };
    expect(newField(ask, [genre])).toEqual({ ...genre, subject_kinds: ['book', 'film'] });
    expect(newField({ ...ask, type: 'number' }, [genre])).toMatchObject({ id: 'genre_2', subject_kinds: ['film'], meta: { value_type: 'number' } });
    expect(newField({ ...ask, label: 'Directed by', type: 'link', to: 'person' }, [genre])).toEqual({ id: 'directed_by', subject_kinds: ['film'], object_kind: 'person', cardinality: 'many', meta: { label: 'Directed by', filterable: true } });
  });

  it('writes plurals and names a kind the way its graph does', () => {
    expect(['Board game', 'Box', 'Story', 'Person', 'Series', 'Toy'].map(pluralOf)).toEqual(['Board games', 'Boxes', 'Stories', 'People', 'Series', 'Toys']);
    nameKinds({ game: { one: 'Escape room', many: 'Escape rooms' } });
    expect(oneKind('game')).toBe('an escape room');
    nameKinds(undefined);
  });

  it('leaves a hidden field out of tables, filters and forms', () => {
    const old = attr('old', ['book'], { hidden: true });
    expect(fieldsFor([old], 'book')).toEqual([]);
    expect(attrPredicatesFor([old], 'book')).toEqual([]);
    expect(editable([old], 'book')).toEqual([]);
  });

  it('asks a yes or no field with a boolean', () => {
    const owned = attr('owned', ['book'], { value_type: 'bool' });
    expect(stateToQuery({ find: 'book', rows: [{ type: 'attr', predicate: 'owned', op: 'eq', value: 'false' }] }, new Map([['owned', owned]])).where).toEqual([{ attr: { predicate: 'owned', eq: false } }]);
  });
});

describe('a field that says how its value reads', () => {
  const ask = { kind: 'book', options: ['A', 'B'], to: '*' };
  const margin = newField({ ...ask, label: 'Margin', type: 'percent' }, []);
  const price = newField({ ...ask, label: 'Price', type: 'currency', currency: 'EUR' }, []);

  it('is kept as a number or text with a format', () => {
    expect(margin.meta).toEqual({ label: 'Margin', filterable: true, value_type: 'number', format: 'percent' });
    expect(price.meta).toMatchObject({ value_type: 'number', format: 'currency', currency: 'EUR' });
    expect(newField({ ...ask, label: 'Awards', type: 'many' }, [])).toMatchObject({ cardinality: 'many', meta: { value_type: 'text', options: ['A', 'B'] } });
    expect(newField({ ...ask, kind: 'film', label: 'Price', type: 'currency', currency: 'USD' }, [price]).id).toBe('price_2');
    expect([margin, price].map(fieldType)).toEqual(['percent', 'currency']);
  });

  it('shows that way in tables, and as words', () => {
    expect(fieldsFor([margin, price], 'book').map((f) => f.type)).toEqual(['percent', 'currency']);
    expect(formatText(margin.meta, 12.5)).toBe('12.5%');
    expect(formatText(price.meta, 1200)).toBe('€1,200');
    expect(formatText(undefined, 1200)).toBeNull();
  });

  it('is offered only by a server that knows it', () => {
    expect(fieldTypes().map((t) => t.value)).toEqual(['text', 'options', 'many', 'number', 'date', 'bool', 'url', 'link']);
    expect(fieldTypes(['email']).map((t) => t.value)).toContain('email');
  });
});

describe('the other side of a link', () => {
  const cites: Predicate = { id: 'cites', subject_kinds: ['paper'], object_kind: 'paper', cardinality: 'many', meta: { label: 'Cites' } };
  const names = (p: Predicate) => [incomingLabel, roleOf].map((f) => f(p.id, new Map([[p.id, p]])));
  it('is never named like this one', () => {
    expect(names(cites)).toEqual(['Cites by', 'Cites by']);
    expect(names({ ...cites, meta: { ...cites.meta, inverse: 'Cited by' } })).toEqual(['Cited by', 'Cited by']);
    expect(newField({ kind: 'paper', label: 'Cites', type: 'link', options: [], to: 'paper', inverse: 'Cited by' }, []).meta).toEqual({ label: 'Cites', filterable: true, inverse: 'Cited by' });
  });
});

describe('Settings, Kinds and fields', () => {
  beforeEach(clearCache);
  const PREDS = [attr('name', ['book', 'topic'], { label: 'Name' }), attr('pages', ['book'], { label: 'Pages', value_type: 'int' })];
  function open(can: NonNullable<ServerCard['you']['can']>) {
    const m = mockFetch({
      'GET /v0/server': () => ({ rebox: 'v0', name: 'Club', description: null, access: 'public', kinds: ['book', 'list', 'topic'], kind_names: { topic: { one: 'Board game', many: 'Board games' } }, you: { role: 'user', id: 'ada', name: 'Ada', graph_role: 'steward', can_read: true, can } }),
      'GET /v0/predicates': () => PREDS,
      'GET /v0/stats': () => ({ entities: {}, claims: 0, layers: [], predicates: [], last_seq: 0 }),
      'POST /v0/admin/predicates': () => ({}),
      'POST /v0/admin/kinds': () => ({}),
    });
    render(
      <ServerProvider serverKey={HOME} client={createClient({ fetch: m.fetch })}>
        <MemoryRouter initialEntries={['/settings/fields']}>
          <AppRoutes />
        </MemoryRouter>
      </ServerProvider>,
    );
    return m;
  }
  const sent = (m: ReturnType<typeof open>, url: string) => m.calls.find((c) => c.url === url)?.body;

  it('lets a steward add a field and a kind', async () => {
    const m = open({ publish: true, vocabulary: true });
    expect(within(await screen.findByRole('list', { name: 'Kinds' })).getAllByRole('button').map((b) => b.textContent)).toEqual(['Board games', 'Books']);
    await userEvent.click(within(screen.getByRole('list', { name: 'Kinds' })).getByRole('button', { name: 'Books' }));
    await userEvent.click(within(await screen.findByRole('region', { name: 'Books' })).getByRole('button', { name: 'Add a field' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add a field to books' });
    await userEvent.type(within(dialog).getByLabelText('Name'), 'Pages');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add' }));
    expect((await within(dialog).findByRole('alert')).textContent).toBe('Books already have a field called Pages.');
    await userEvent.type(within(dialog).getByLabelText('Name'), ' read');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(sent(m, '/v0/admin/predicates')).toEqual({ predicates: [{ id: 'pages_read', subject_kinds: ['book'], object_kind: null, cardinality: 'one', meta: { label: 'Pages read', value_type: 'text', filterable: true } }] }));

    await userEvent.click(screen.getByRole('button', { name: 'Add a kind' }));
    const kind = await screen.findByRole('dialog', { name: 'Add a kind' });
    await userEvent.type(within(kind).getByLabelText('Name'), 'Film series');
    await userEvent.clear(within(kind).getByLabelText('Several of them'));
    await userEvent.type(within(kind).getByLabelText('Several of them'), 'Film series');
    await userEvent.click(within(kind).getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(sent(m, '/v0/admin/kinds')).toEqual({ id: 'filmseries', one: 'Film series', many: 'Film series' }));
  });

  it('hides a field without losing what else it says', async () => {
    const m = open({ publish: true, vocabulary: true });
    await userEvent.click(within(await screen.findByRole('list', { name: 'Kinds' })).getByRole('button', { name: 'Books' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Pages actions' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Hide' }));
    await waitFor(() => expect(sent(m, '/v0/admin/predicates')).toEqual({ predicates: [{ ...PREDS[1], meta: { ...PREDS[1]!.meta, hidden: true } }] }));
  });

  it('is not offered to an editor', async () => {
    open({ publish: true });
    expect(await screen.findByRole('tab', { name: 'You' })).toBeTruthy();
    expect(screen.queryByRole('tab', { name: 'Kinds and fields' })).toBeNull();
  });
});
