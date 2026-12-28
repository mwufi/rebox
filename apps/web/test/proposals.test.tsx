import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { createClient, type Proposal, type ServerCard } from '../src/api';
import { clearCache } from '../src/lib/hooks';
import { HOME } from '../src/lib/servers';
import { ServerProvider } from '../src/lib/session';
import { ReviewPage } from '../src/pages/Review';
import { Toaster } from '../src/ui';
import { PREDICATES, QUILLWORK, mockFetch, ref } from './fixtures';

const quill = ref(QUILLWORK.id, 'Quillwork');
const tern = { new: 'tern', kind: 'company', name: 'Tern' };
type Line = Proposal['changes'][number];
const line = (p: Pick<Line, 'subject' | 'predicate'> & Partial<Line>): Line => ({ op: 'set' as const, value: null, object: null, valid_from: null, valid_to: null, current: null, status: 'open' as const, needs: [], ...p });
const PROPOSAL: Proposal = {
  id: 5,
  created_at: '2026-12-01T10:00:00.000Z',
  via: 'Claude',
  who: 'everyone',
  status: 'open',
  note: 'Zen said so',
  source: null,
  changes: [
    line({ subject: tern, predicate: 'name', value: 'Tern' }),
    line({ subject: tern, predicate: 'description', value: 'Ships birds', needs: [0] }),
    line({ subject: quill, predicate: 'yc_batch', value: 'S24', current: { value: 'W24', valid_from: null, valid_to: null } }),
  ],
  same_name: { tern: [ref('rbx:company:other-tern', 'Tern')] },
};
const after = (...status: Proposal['changes'][number]['status'][]): Proposal => ({ ...PROPOSAL, status: status.includes('open') ? 'open' : 'decided', changes: PROPOSAL.changes.map((c, i) => ({ ...c, status: status[i]! })) });

const STEWARD: ServerCard['you'] = { role: 'user', id: 'ada', name: 'Ada', can_read: true, can: { review: true, publish: true, suggest: true } };
const MEMBER: ServerCard['you'] = { ...STEWARD, can: { suggest: true } };

function setup(you: ServerCard['you'], extra: Parameters<typeof mockFetch>[0] = {}, path = '/review') {
  clearCache();
  let list = [PROPOSAL];
  const keep = (p: Proposal) => (list = p.status === 'open' ? [p] : []);
  const m = mockFetch({
    'GET /v0/server': () => ({ rebox: 'v0', name: 'North Beam', description: null, access: 'public', kinds: [], you }),
    'GET /v0/predicates': () => PREDICATES,
    'GET /v0/suggestions': () => ({ suggestions: [], next: null }),
    'GET /v0/suggestions?status=open': () => ({ suggestions: [], next: null }),
    'GET /v0/suggestions?status=declined': () => ({ suggestions: [], next: null }),
    'GET /v0/suggestions?status=accepted': () => ({ suggestions: [], next: null }),
    'GET /v0/review?status=open': () => [],
    'GET /v0/removals': () => [],
    'GET /v0/removals?status=held': () => [],
    'GET /v0/me/proposals?limit=100': () => ({ proposals: list, next: null }),
    'POST /v0/me/proposals/5/approve': (b: unknown) => {
      const { changes } = b as { changes: number[] };
      const p = after(...([0, 1, 2].map((i) => (changes.includes(i) ? 'approved' : 'open')) as 'open'[]));
      keep(p);
      return { proposal: p, published: true, action: 'a1' };
    },
    'POST /v0/me/proposals/5/decline': () => {
      const p = after('declined', 'declined', 'declined');
      keep(p);
      return p;
    },
    'POST /v0/edits/a1/undo': () => ({ action: 'a2' }),
    ...extra,
  });
  render(
    <ServerProvider serverKey={HOME} client={createClient({ fetch: m.fetch })}>
      <MemoryRouter initialEntries={[path]}>
        <ReviewPage />
      </MemoryRouter>
      <Toaster />
    </ServerProvider>,
  );
  return { user: userEvent.setup(), posts: () => m.calls.filter((c) => c.method === 'POST').map((c) => [c.url, c.body]) };
}
const card = () => screen.findByRole('listitem', { name: 'From Claude, 5' });
const box = (of: HTMLElement, name: string) => within(of).getByRole('checkbox', { name });

describe('what assistants propose', () => {
  it('opens first, says who would see it, and is approved in one go', async () => {
    const { user, posts } = setup(STEWARD);
    const it = await card();
    expect(within(it).getByText('Everyone')).toBeTruthy();
    expect(within(it).getByText('Zen said so')).toBeTruthy();
    expect(within(it).getByText('W24').closest('del')).toBeTruthy();
    expect(within(it).getByText(/There is already a company with this name/)).toBeTruthy();
    await user.click(within(it).getByRole('button', { name: 'Approve all' }));
    expect(await screen.findByText('Nothing from your assistants')).toBeTruthy();
    await user.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(posts()).toEqual([['/v0/me/proposals/5/approve', { changes: [0, 1, 2] }], ['/v0/edits/a1/undo', {}]]));
  });

  it('leaves out one line, then declines what is left', async () => {
    const { user, posts } = setup(STEWARD);
    const it = await card();
    await user.click(box(it, 'Quillwork, yc batch'));
    await user.click(within(it).getByRole('button', { name: 'Approve 2' }));
    expect(await screen.findByText('2 approved already')).toBeTruthy();
    const rest = await card();
    // What was left out is not chosen by itself afterwards.
    expect((within(rest).getByRole('button', { name: 'Approve' }) as HTMLButtonElement).disabled).toBe(true);
    await user.click(within(rest).getByRole('button', { name: 'Decline the rest' }));
    await waitFor(() => expect(posts()).toEqual([['/v0/me/proposals/5/approve', { changes: [0, 1] }], ['/v0/me/proposals/5/decline', { changes: [2] }]]));
  });

  it('leaves out what is about a new thing along with it, and brings it back the same way', async () => {
    const { user } = setup(STEWARD);
    const it = await card();
    await user.click(box(it, 'Tern, name'));
    expect(within(it).getByRole('button', { name: 'Approve 1' })).toBeTruthy();
    await user.click(box(it, 'Tern, description'));
    expect(box(it, 'Tern, name').getAttribute('aria-checked')).toBe('true');
    expect(within(it).getByRole('button', { name: 'Approve all' })).toBeTruthy();
  });

  it('asks again before it adds something that was taken down', async () => {
    let asked = 0;
    const { user, posts } = setup(STEWARD, {
      'POST /v0/me/proposals/5/approve': () =>
        asked++ ? { proposal: after('approved', 'approved', 'approved'), published: true, action: null } : new Response(JSON.stringify({ error: 'taken_down', message: 'Tern was removed for good' }), { status: 409 }),
    });
    await user.click(within(await card()).getByRole('button', { name: 'Approve all' }));
    expect(await screen.findByText(/approve again/)).toBeTruthy();
    await user.click(within(await card()).getByRole('button', { name: 'Approve all' }));
    await waitFor(() => expect(posts()[1]).toEqual(['/v0/me/proposals/5/approve', { changes: [0, 1, 2], taken_down: true }]));
  });

  it('is there for a member too, who is told that a steward comes next', async () => {
    setup(MEMBER);
    expect(within(await card()).getByText(/goes to a steward next/)).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Your suggestions' })).toBeTruthy();
  });
});
