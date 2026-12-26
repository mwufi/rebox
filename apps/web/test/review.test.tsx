import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { createClient, type Removal, type ReviewItem, type ServerCard, type Suggestion } from '../src/api';
import { clearCache } from '../src/lib/hooks';
import { HOME } from '../src/lib/servers';
import { ServerProvider } from '../src/lib/session';
import { ReviewPage } from '../src/pages/Review';
import { Toaster } from '../src/ui';
import { PREDICATES, QUILLWORK, mockFetch, ref } from './fixtures';

const DUPE = { ...QUILLWORK, id: 'rbx:company:quillwork-inc', name: 'Quillwork Inc', facts: QUILLWORK.facts.slice(0, 3), incoming: [] };
const quill = ref(QUILLWORK.id, 'Quillwork');

const ITEM: ReviewItem = {
  id: 7,
  kind: 'possible_duplicate',
  entity_ids: [QUILLWORK.id, DUPE.id],
  reason: 'same website, different names',
  evidence: [{ key: 'website' }],
  status: 'open',
  resolved_by: null,
  created_at: '2026-10-31T10:00:00.000Z',
  resolved_at: null,
  candidates: [quill, ref(DUPE.id, 'Quillwork Inc')],
};

const suggestion = (p: Partial<Suggestion> = {}): Suggestion => ({
  id: 3,
  created_at: '2026-12-01T10:00:00.000Z',
  author: { id: 'cy', name: 'Cy' },
  note: null,
  source: 'https://example.com/batch',
  status: 'open',
  decided_by: null,
  decided_at: null,
  reason: null,
  changes: [{ op: 'set', subject: quill, predicate: 'yc_batch', value: 'S24', object: null, valid_from: null, valid_to: null, current: { value: 'W24', valid_from: null, valid_to: null } }],
  ...p,
});

const REMOVAL: Removal = {
  id: 9,
  entity: ref('rbx:person:odile', 'Odile Fernsby'),
  status: 'open',
  reason: 'This is me',
  requested_by: { id: 'cy', name: 'Cy' },
  requested_at: '2026-12-01T10:00:00.000Z',
  decided_by: null,
  decided_at: null,
};

const STEWARD: ServerCard['you'] = { role: 'user', id: 'ada', name: 'Ada', can_read: true, can: { review: true, publish: true, suggest: true } };
const OWNER: ServerCard['you'] = { ...STEWARD, can: { ...STEWARD.can, remove: true } };

function setup(you: ServerCard['you'], extra: Parameters<typeof mockFetch>[0] = {}) {
  clearCache();
  const m = mockFetch({
    'GET /v0/server': () => ({ rebox: 'v0', name: 'North Beam', description: null, access: 'public', kinds: [], sign_in: [{ id: 'google', name: 'Google' }], you }),
    'GET /v0/predicates': () => PREDICATES,
    'GET /v0/suggestions': () => ({ suggestions: [], next: null }),
    'GET /v0/review?status=open': () => [],
    'GET /v0/removals': () => [],
    'GET /v0/removals?status=done': () => [],
    'GET /v0/removals?status=held': () => [],
    'GET /v0/entities/rbx%3Acompany%3Aquillwork': () => QUILLWORK,
    'GET /v0/entities/rbx%3Acompany%3Aquillwork-inc': () => DUPE,
    ...extra,
  });
  render(
    <ServerProvider serverKey={HOME} client={createClient({ fetch: m.fetch })}>
      <MemoryRouter>
        <ReviewPage />
      </MemoryRouter>
      <Toaster />
    </ServerProvider>,
  );
  return { ...m, posts: () => m.calls.filter((c) => c.method === 'POST').map((c) => [c.url, c.body]) };
}

describe('suggestions', () => {
  it('shows what would change, publishes it, and can take that back', async () => {
    const { posts } = setup(STEWARD, {
      'GET /v0/suggestions': () => ({ suggestions: [suggestion()], next: null }),
      'POST /v0/suggestions/3/accept': () => ({ ...suggestion({ status: 'accepted' }), action: 'a1' }),
      'POST /v0/edits/a1/undo': () => ({ action: 'a2' }),
    });
    const card = await screen.findByRole('listitem', { name: 'Suggestion 3' });
    expect(within(card).getByText('Cy')).toBeTruthy();
    expect(await within(card).findByText('YC batch')).toBeTruthy();
    expect(within(card).getByText('W24').closest('del')).toBeTruthy();
    expect(within(card).getByText('S24').closest('del')).toBeNull();
    expect(within(card).getByRole('link', { name: 'example.com/batch' }).getAttribute('href')).toBe('https://example.com/batch');
    await userEvent.click(within(card).getByRole('button', { name: 'Accept' }));
    expect(await screen.findByText('No suggestions waiting')).toBeTruthy();
    await userEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(posts()).toEqual([['/v0/suggestions/3/accept', {}], ['/v0/edits/a1/undo', {}]]));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull());
  });

  it('declines with a reason', async () => {
    const { posts } = setup(STEWARD, {
      'GET /v0/suggestions': () => ({ suggestions: [suggestion()], next: null }),
      'POST /v0/suggestions/3/decline': () => suggestion({ status: 'declined' }),
    });
    const card = await screen.findByRole('listitem', { name: 'Suggestion 3' });
    await userEvent.click(within(card).getByRole('button', { name: 'Decline' }));
    await userEvent.type(await screen.findByLabelText('Reason'), 'It is W24{Enter}');
    await waitFor(() => expect(posts()).toEqual([['/v0/suggestions/3/decline', { reason: 'It is W24' }]]));
  });

  it('shows an author their own, and lets them withdraw', async () => {
    const { posts } = setup({ role: 'user', id: 'cy', name: 'Cy', can_read: true, can: { suggest: true } }, {
      'GET /v0/suggestions?status=open': () => ({ suggestions: [suggestion()], next: null }),
      'GET /v0/suggestions?status=declined': () => ({ suggestions: [suggestion({ id: 2, status: 'declined', reason: 'Already here' })], next: null }),
      'GET /v0/suggestions?status=accepted': () => ({ suggestions: [], next: null }),
      'POST /v0/suggestions/3/withdraw': () => suggestion({ status: 'withdrawn' }),
    });
    expect(await screen.findByRole('heading', { name: 'Your suggestions' })).toBeTruthy();
    expect(await screen.findByText('Already here')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Withdraw' }));
    await waitFor(() => expect(screen.queryByText('Waiting for a steward')).toBeNull());
    expect(posts()).toEqual([['/v0/suggestions/3/withdraw', {}]]);
  });

  it('asks a visitor to sign in', async () => {
    const m = setup({ role: 'anonymous', can_read: true, can: {} });
    expect(await screen.findByRole('button', { name: 'Continue with Google' })).toBeTruthy();
    expect(m.calls.filter((c) => c.url !== '/v0/server')).toEqual([]);
  });
});

describe('duplicates', () => {
  const routes = {
    'GET /v0/review?status=open': () => [ITEM],
    'POST /v0/admin/merge': (b: unknown) => ({ merged: b, review_id: 7, seq: 100 }),
    'POST /v0/admin/split': () => ({ split: {}, seq: 101 }),
    'POST /v0/admin/review/7/dismiss': () => ({ ...ITEM, status: 'dismissed' }),
  };

  it('opens on the queue that has something in it, and compares side by side', async () => {
    setup(STEWARD, routes);
    const item = await screen.findByRole('listitem', { name: 'Possible duplicate 7' });
    expect(within(item).getByText('same website, different names')).toBeTruthy();
    await waitFor(() => expect(within(item).getByRole('rowheader', { name: 'Description' }).closest('tr')!.className).toBe('same'));
    expect(within(item).getByRole('rowheader', { name: 'YC batch' }).closest('tr')!.className).toBe('');
  });

  it('merges the other into the kept one, and can split it off again', async () => {
    const { posts } = setup(STEWARD, routes);
    await userEvent.click(await screen.findByRole('button', { name: `Merge into Quillwork, ${QUILLWORK.id}` }));
    expect(await screen.findByText('No possible duplicates')).toBeTruthy();
    await userEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(posts()).toEqual([['/v0/admin/merge', { from: DUPE.id, into: QUILLWORK.id, review_id: 7 }], ['/v0/admin/split', { id: DUPE.id }]]));
  });

  it('keeps them apart', async () => {
    const { posts } = setup(STEWARD, routes);
    await userEvent.click(await screen.findByRole('button', { name: 'Not the same' }));
    await waitFor(() => expect(posts()).toEqual([['/v0/admin/review/7/dismiss', {}]]));
  });

  it('says what went wrong and keeps the item', async () => {
    setup(STEWARD, { ...routes, 'POST /v0/admin/merge': () => new Response(JSON.stringify({ error: 'validation', details: [{ index: -1, message: 'it is already merged' }] }), { status: 400 }) });
    await userEvent.click(await screen.findByRole('button', { name: `Merge into Quillwork, ${QUILLWORK.id}` }));
    expect((await screen.findAllByText(/already merged/)).length).toBeGreaterThan(0);
    expect(screen.getByRole('listitem', { name: 'Possible duplicate 7' })).toBeTruthy();
  });
});

describe('held people', () => {
  const PERSON = { id: 4, source: 'directory', record: 'q', kind: 'company', name: 'Quill Work', keys: [{ predicate: 'github', value: 'quill-2' }], status: 'open' as const, entity: null, decided_by: null, note: null, created_at: ITEM.created_at };
  const item: ReviewItem = { ...ITEM, kind: 'ambiguous_match', entity_ids: [QUILLWORK.id], candidates: [quill], held: [PERSON] };
  const routes = {
    'GET /v0/review?status=open': () => [item],
    'POST /v0/admin/held/4': (b: unknown) => ({ ...PERSON, status: 'adding', entity: (b as { entity: string | null }).entity, decided_by: 'ada' }),
    'POST /v0/admin/review/7/dismiss': () => ({ ...item, status: 'dismissed' }),
  };

  it('says who one is, and that the facts are on their way', async () => {
    const { posts } = setup(STEWARD, routes);
    const card = await screen.findByRole('listitem', { name: 'Held person 4' });
    expect(within(card).getByText('quill-2')).toBeTruthy();
    expect(within(card).queryByRole('button', { name: /Merge/ })).toBeNull();
    await userEvent.click(within(card).getByRole('button', { name: `It is Quillwork, ${QUILLWORK.id}` }));
    expect(await within(card).findByText('Adding the facts to Quillwork')).toBeTruthy();
    expect(within(card).queryByRole('button')).toBeNull();
    expect(posts()).toEqual([['/v0/admin/held/4', { entity: QUILLWORK.id }]]);
  });

  it('can be somebody new, or left out', async () => {
    const { posts } = setup(STEWARD, routes);
    await userEvent.click(await screen.findByRole('button', { name: 'Somebody new' }));
    expect(await screen.findByText('Adding the facts to a new entry')).toBeTruthy();
    expect(posts()).toEqual([['/v0/admin/held/4', { entity: null }]]);
  });

  it('says why it is asked again, and leaves a record out', async () => {
    const note = 'The record has changed since.';
    const { posts } = setup(STEWARD, { ...routes, 'GET /v0/review?status=open': () => [{ ...item, held: [{ ...PERSON, note }] }] });
    expect(await screen.findByText(note)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Leave out' }));
    expect(await screen.findByText('No possible duplicates')).toBeTruthy();
    expect(posts()).toEqual([['/v0/admin/review/7/dismiss', {}]]);
  });
});

describe('removals', () => {
  it('lets a steward keep an entry, but not take it down', async () => {
    const { posts } = setup(STEWARD, { 'GET /v0/removals': () => [REMOVAL], 'POST /v0/removals/9/dismiss': () => ({ ok: true }) });
    expect(await screen.findByText('This is me')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Take down' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Keep it' }));
    await waitFor(() => expect(posts()).toEqual([['/v0/removals/9/dismiss', {}]]));
  });

  it('asks an owner whether a new entry with a removed name is the same', async () => {
    const held: Removal = { ...REMOVAL, id: 11, entity: ref('rbx:person:new', null), status: 'held', reason: 'asked by email', requested_by: null, found_by: { worker: 'books-spider-000001', url: 'https://books.example/a' } };
    const { posts } = setup(OWNER, { 'GET /v0/removals?status=held': () => [held, { ...held, id: 12 }], 'POST /v0/removals/11/lift': () => ({ ok: true }), 'POST /v0/removals/12/keep-out': () => ({ ok: true }) });
    const card = await screen.findByRole('listitem', { name: 'Held entry 11' });
    expect(within(card).getByRole('link', { name: 'books.example' })).toBeTruthy();
    await userEvent.click(within(card).getByRole('button', { name: 'Not the same' }));
    await userEvent.click(within(await screen.findByRole('listitem', { name: 'Held entry 12' })).getByRole('button', { name: 'Keep out' }));
    await waitFor(() => expect(posts().map(([url]) => url)).toEqual(['/v0/removals/11/lift', '/v0/removals/12/keep-out']));
  });

  it('lets an owner take it down, only with a reason', async () => {
    const { posts } = setup(OWNER, { 'GET /v0/removals': () => [REMOVAL], 'POST /v0/entities/rbx%3Aperson%3Aodile/remove': () => ({ removal_id: 9, claims: 8 }) });
    await userEvent.click(await screen.findByRole('button', { name: 'Take down' }));
    const dialog = await screen.findByRole('dialog');
    const go = within(dialog).getByRole('button', { name: 'Take down for good' }) as HTMLButtonElement;
    expect(go.disabled).toBe(true);
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'Asked to be removed' } });
    await userEvent.click(go);
    await waitFor(() => expect(posts()).toEqual([['/v0/entities/rbx%3Aperson%3Aodile/remove', { reason: 'Asked to be removed' }]]));
    expect(await screen.findByText('Nobody has asked for a removal')).toBeTruthy();
  });
});
