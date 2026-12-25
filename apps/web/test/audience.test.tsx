import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient, type EntityView, type ServerCard } from '../src/api';
import { SeeingNotice } from '../src/components/Audience';
import { privateCounts, spaceOfId, spaceOfLayer } from '../src/lib/audience';
import { clearCache } from '../src/lib/hooks';
import { fieldsFor, toRow } from '../src/lib/kindTable';
import { openAll } from '../src/lib/lists';
import { seeAsEveryone, seeingAsEveryone } from '../src/lib/see';
import { HOME, saveServer } from '../src/lib/servers';
import { ServerProvider, useSession } from '../src/lib/session';
import { EntityPage } from '../src/pages/Entity';
import { PREDICATES, fact, mockFetch, ref } from './fixtures';

const FIRM: ServerCard = {
  rebox: 'v0',
  name: 'Harbor Ventures',
  description: null,
  access: 'private',
  kinds: ['company', 'person'],
  you: { role: 'user', can_read: true, id: 'ines', name: 'Ines Duarte', graph_role: 'editor', layers: [], local_ids: 'uaaaaaaaaaa-', can: { suggest: true, publish: true, team: true, review: false, vocabulary: false, manage: false, remove: false } },
};
const HALYARD = ref('rbx:company:halyard', 'Halyard');
const FUND = ref('local:company:t-fund', 'Lattice Row');
const noor = { id: 'noor', name: 'Noor Haddad' };
const VIEW: EntityView = {
  id: HALYARD.id,
  kind: 'company',
  name: 'Halyard',
  merged_from: [],
  facts: [
    fact({ predicate: 'name', value: 'Halyard', subject: HALYARD }),
    fact({ predicate: 'domain', value: 'halyard.example', subject: HALYARD, layer: 'public/people', source: 'people', by: { id: 'ines', name: 'Ines Duarte' } }),
    fact({ predicate: 'founded_year', value: 2023, subject: HALYARD, layer: 'firm/crm', source: 'crm', by: noor }),
    fact({ predicate: 'yc_batch', value: 'W23', subject: HALYARD, layer: 'user/ines/crm', source: 'crm' }),
  ],
  incoming: [fact({ predicate: 'founded', subject: FUND, object: HALYARD, layer: 'firm/crm', source: 'crm', by: noor })],
};

beforeEach(() => clearCache());
afterEach(() => {
  vi.unstubAllGlobals();
  seeAsEveryone(null);
});

function open(view: EntityView, card: ServerCard = FIRM) {
  const m = mockFetch({ 'GET /v0/server': () => card, 'GET /v0/predicates': () => PREDICATES, [`GET /v0/entities/${encodeURIComponent(view.id)}`]: () => view });
  render(
    <ServerProvider serverKey={HOME} client={createClient({ fetch: m.fetch })}>
      <MemoryRouter initialEntries={[`/e/${view.id}`]}>
        <Routes>
          <Route path="/e/:id" element={<EntityPage />} />
        </Routes>
      </MemoryRouter>
    </ServerProvider>,
  );
}

describe('who can see a thing', () => {
  it('is read from the layer of a fact and the id of an entry', () => {
    expect(['public/people', 'public', 'firm/crm', 'team/deals/x', 'user/ines/crm'].map(spaceOfLayer)).toEqual([null, null, 'team', 'team', 'me']);
    expect(['rbx:company:halyard', 'local:company:t-1', 'local:company:g0123456789-1', 'local:list:u0123456789-1'].map(spaceOfId)).toEqual([null, 'team', 'team', 'me']);
    expect(privateCounts([...VIEW.facts, ...VIEW.incoming])).toEqual({ team: 2, me: 1 });
  });

  it('shows on the page: private facts are marked and name who added them', async () => {
    open(VIEW);
    const row = async (text: string) => (await screen.findByText(text)).closest('dd, li') as HTMLElement;
    expect((await row('halyard.example')).dataset.space).toBeUndefined();
    expect((await row('2023')).dataset.space).toBe('team');
    expect((await row('W23')).dataset.space).toBe('me');
    expect(within(await row('2023')).getByRole('button', { name: 'Source: Noor Haddad. Only your team can see this' })).toBeTruthy();
    expect(within(await row('W23')).getByRole('button', { name: 'Source: You. Only you can see this' })).toBeTruthy();
    const link = await row('Lattice Row');
    expect(link.dataset.space).toBe('team');
    expect(within(link).getByRole('img', { name: 'Only your team can see this' })).toBeTruthy();

    // On a graph for members only, everyone is its members.
    await userEvent.click(within(await row('halyard.example')).getByRole('button', { name: 'Source: You' }));
    expect(within(await screen.findByRole('dialog')).getByText('All members')).toBeTruthy();
  });

  it('says under the name how much of the page only some can see', async () => {
    open(VIEW);
    const who = await screen.findByRole('button', { name: /^All members/ });
    expect(who.textContent).toBe('All membersTeam2Only me1');
    await userEvent.click(who);
    expect(await screen.findByRole('button', { name: 'See what all members see' })).toBeTruthy();
  });

  it('says so when the whole entry is private', async () => {
    open({ ...VIEW, id: FUND.id, name: FUND.name, incoming: [], facts: [fact({ predicate: 'name', value: FUND.name, subject: FUND, layer: 'firm/crm' })] });
    await userEvent.click(await screen.findByRole('button', { name: 'Only your team can see this' }));
    expect(await screen.findByText('Cannot see it, nor find it by its name')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^See what/ })).toBeNull();
  });

  it('marks a table cell only when nothing in it is known to everyone', () => {
    const fields = fieldsFor(PREDICATES, 'company').filter((f) => ['founded_year', 'in:founded', 'domain'].includes(f.key));
    const row = toRow(fields, {
      ...HALYARD,
      reasons: [],
      cells: {
        founded_year: { items: [{ value: 2023, source: 'crm', layer: 'firm/crm' }] },
        domain: { items: [{ value: 'halyard.example', source: 'people' }] },
        'in:founded': { items: [{ entity: FUND, source: 'crm', layer: 'firm/crm' }, { entity: HALYARD, source: 'people' }] },
      },
    });
    expect(row.spaces).toEqual({ founded_year: 'team' });
  });
});

describe('seeing what everyone sees', () => {
  function Name() {
    const { card, asEveryone } = useSession();
    return <p>{card ? `${card.you.role} ${asEveryone ? 'as everyone' : 'as myself'}` : 'loading'}</p>;
  }
  /** A home server that knows the header, or one from before it did. */
  function visit(access: 'public' | 'private', { old = false } = {}) {
    const sent: { auth?: string; see?: string }[] = [];
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit = {}) => {
      const h = (init.headers ?? {}) as Record<string, string>;
      sent.push({ auth: h.authorization, see: h['x-rebox-see'] });
      const as = h.authorization && (old || !h['x-rebox-see']) ? FIRM.you : { role: 'anonymous', can_read: access === 'public' || !!h.authorization };
      return new Response(JSON.stringify({ ...FIRM, access, you: as }), { status: 200 });
    });
    saveServer({ key: HOME, url: '', access, token: 'rbxu_ines_x' });
    seeAsEveryone(HOME);
    render(
      <ServerProvider serverKey={HOME}>
        <SeeingNotice />
        <Name />
      </ServerProvider>,
    );
    return sent;
  }

  it('leaves the token out on a public graph', async () => {
    const sent = visit('public');
    await screen.findByText('anonymous as everyone');
    expect(sent).toEqual([{ auth: undefined, see: undefined }]);
    expect(screen.getByRole('status').textContent).toContain('everyone on the internet');
  });

  it('asks a members-only graph to leave out what is private', async () => {
    const sent = visit('private');
    await screen.findByText('anonymous as everyone');
    expect(sent).toEqual([{ auth: 'Bearer rbxu_ines_x', see: 'everyone' }]);
    expect(screen.getByRole('status').textContent).toContain('every member');
  });

  it('stops rather than pass off a private view as everyone’s, on a server that does not know how', async () => {
    visit('private', { old: true });
    await screen.findByText('user as myself');
    await waitFor(() => expect(seeingAsEveryone(HOME)).toBe(false));
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('shows no lists, not even the reader’s own from other graphs', async () => {
    seeAsEveryone(HOME);
    const client = createClient({ fetch: mockFetch({}).fetch });
    expect(await openAll([{ key: HOME, url: '', token: 'x' }, { key: 'b.example.com', url: 'https://b.example.com', token: 'y' }], { key: HOME, client, card: FIRM })).toEqual({ shelves: [], missed: [] });
  });
});
