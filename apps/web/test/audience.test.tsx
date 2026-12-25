import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient, type EntityView, type ServerCard } from '../src/api';
import { EditFact, NewEntry } from '../src/components/EditFact';
import { LensNotice, LensSwitch } from '../src/components/Lens';
import { privateCounts, spaceOfId, spaceOfLayer } from '../src/lib/audience';
import { clearCache, useApi, useAsync } from '../src/lib/hooks';
import { fieldsFor, toRow } from '../src/lib/kindTable';
import { openAll } from '../src/lib/lists';
import { keepLens, lensOn, type Lens } from '../src/lib/see';
import { HOME, saveServer } from '../src/lib/servers';
import { ServerProvider, useSession } from '../src/lib/session';
import { EntityPage } from '../src/pages/Entity';
import { Toaster, TooltipProvider } from '../src/ui';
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
  keepLens(HOME, 'me');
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

  it('says under the name how much each audience adds, and lights it up when pointed at', async () => {
    open(VIEW);
    const who = await screen.findByRole('group', { name: 'Who can see this' });
    expect(within(who).getAllByRole('button').map((b) => b.textContent)).toEqual(['All members2', 'Team2', 'Only me1']);
    await userEvent.hover(within(who).getByRole('button', { name: /^Team/ }));
    expect(document.documentElement.dataset.lit).toBe('team');
    await userEvent.unhover(within(who).getByRole('button', { name: /^Team/ }));
    expect(document.documentElement.dataset.lit).toBeUndefined();
  });

  it('says so when the whole entry is private', async () => {
    open({ ...VIEW, id: FUND.id, name: FUND.name, incoming: [], facts: [fact({ predicate: 'name', value: FUND.name, subject: FUND, layer: 'firm/crm' })] });
    const who = await screen.findByRole('group', { name: 'Who can see this' });
    expect(who.textContent).toBe('Only your team can see this');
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

describe('the lens', () => {
  /** Something kept only for the person, asked for again with every lens. */
  function Name() {
    const { card, lens } = useSession();
    const client = useApi();
    const secret = useAsync('secret', () => client.request<{ says: string }>('GET', '/v0/secret'));
    return (
      <p>
        {card ? `${card.you.role} as ${lens}` : 'loading'}: {secret.data?.says}
      </p>
    );
  }
  const says = (text: string) => screen.findByText((_, el) => el?.tagName === 'P' && el.textContent === text);

  /** A home server that knows the header, or one from before it did. */
  function visit(access: 'public' | 'private', { old = false, lens = 'me' as Lens } = {}) {
    const sent: { path: string; auth?: string; see?: string }[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
      const h = (init.headers ?? {}) as Record<string, string>;
      const see = old ? undefined : h['x-rebox-see'];
      sent.push({ path: url, auth: h.authorization, see: h['x-rebox-see'] });
      const who = !h.authorization || see === 'everyone' ? 'everyone' : (see ?? 'me');
      const you = who === 'everyone' ? { role: 'anonymous', can_read: access === 'public' || !!h.authorization } : { ...FIRM.you, ...(who === 'team' ? { seeing: 'team' } : {}) };
      return new Response(JSON.stringify(url.endsWith('/v0/secret') ? { says: `for ${who}` } : { ...FIRM, access, you }), { status: 200 });
    });
    saveServer({ key: HOME, url: '', access, token: 'rbxu_ines_x' });
    keepLens(HOME, lens, true);
    render(
      <ServerProvider serverKey={HOME}>
        <TooltipProvider>
          <LensSwitch />
        </TooltipProvider>
        <LensNotice />
        <Name />
        <Toaster />
      </ServerProvider>,
    );
    return sent;
  }
  const choose = async (name: string) => userEvent.click(await screen.findByRole('button', { name }));
  const pressed = () => screen.getAllByRole('button', { pressed: true }).map((b) => b.textContent);

  it('turns the open page to the team, to everyone and back, and keeps no answer meant for other eyes', async () => {
    const sent = visit('private');
    await says('user as me: for me');
    expect(pressed()).toEqual(['You']);

    await choose('Team');
    await says('user as team: for team');
    expect(screen.queryByText(/for me/)).toBeNull();
    expect(lensOn(HOME)).toBe('team');
    expect(screen.getByRole('status').textContent).toContain('You see what your team sees');

    await choose('All members');
    await says('anonymous as everyone: for everyone');
    expect(pressed()).toEqual(['All members']);
    // The way back to the team is still there, although the card no longer says there is one.
    expect(screen.getByRole('button', { name: 'Team' })).toBeTruthy();
    expect(sent.filter((r) => r.path.endsWith('/v0/secret')).map((r) => [r.auth, r.see])).toEqual([
      ['Bearer rbxu_ines_x', undefined],
      ['Bearer rbxu_ines_x', 'team'],
      ['Bearer rbxu_ines_x', 'everyone'],
    ]);

    await choose('Back to my view');
    await says('user as me: for me');
    expect(screen.queryByRole('status')).toBeNull();
    expect(lensOn(HOME)).toBe('me');
  });

  it('leaves the token out to see a public graph as everyone', async () => {
    const sent = visit('public', { lens: 'everyone' });
    await says('anonymous as everyone: for everyone');
    expect(new Set(sent.map((r) => r.auth))).toEqual(new Set([undefined]));
    expect(screen.getByRole('status').textContent).toContain('You see what visitors see');
  });

  it.each(['team', 'everyone'] as const)('does not pass off a private view as that of %s, on a server that does not know how', async (lens) => {
    visit('private', { old: true });
    await says('user as me: for me');
    await choose(lens === 'team' ? 'Team' : 'All members');
    await screen.findAllByText(/needs a newer version/);
    expect(pressed()).toEqual(['You']);
    expect(lensOn(HOME)).toBe('me');
  });

  it('gives up a lens kept from before when the server cannot show it', async () => {
    visit('private', { old: true, lens: 'team' });
    await says('user as me: for me');
    await waitFor(() => expect(lensOn(HOME)).toBe('me'));
    expect(screen.queryByText(/You see what/)).toBeNull();
  });

  it.each(['team', 'everyone'] as const)('shows no lists as %s, not even the reader’s own from other graphs', async (lens) => {
    keepLens(HOME, lens);
    const client = createClient({ fetch: mockFetch({}).fetch });
    expect(await openAll([{ key: HOME, url: '', token: 'x' }, { key: 'b.example.com', url: 'https://b.example.com', token: 'y' }], { key: HOME, client, card: FIRM })).toEqual({ shelves: [], missed: [] });
  });
});

describe('adding for some and not for others', () => {
  const spaces = (...s: ('team' | 'me')[]): ServerCard => ({ ...FIRM, you: { ...FIRM.you, spaces: s } });
  const done = () => ({ published: true, entities: { it: 'local:company:t-new' }, action: 'a1' });
  function show(card: ServerCard, ui: ReactNode) {
    const m = mockFetch({ 'GET /v0/server': () => card, 'GET /v0/predicates': () => PREDICATES, 'POST /v0/edits': done, 'POST /v0/crm/team/edits': done, 'POST /v0/crm/me/edits': done });
    render(
      <ServerProvider serverKey={HOME} client={createClient({ fetch: m.fetch })}>
        <MemoryRouter>{ui}</MemoryRouter>
        <Toaster />
      </ServerProvider>,
    );
    return () => m.calls.filter((c) => c.method === 'POST').map((c) => [c.url, c.body]);
  }
  const choices = () => within(screen.getByRole('radiogroup', { name: 'Who can see it' })).getAllByRole('radio').map((r) => (r as HTMLInputElement).closest('label')!.textContent);

  it('starts with everyone, says on the button who will see it, and keeps the choice for the next one', async () => {
    const sent = show(spaces('team', 'me'), <EditFact entity={HALYARD} predicate="domain" />);
    await userEvent.type(await screen.findByLabelText('Domain'), 'halyard.example');
    expect(choices()).toEqual(['All members', 'Team', 'Only me']);
    expect(screen.getByRole('button', { name: 'Add for all members' })).toBeTruthy();
    await userEvent.click(screen.getByRole('radio', { name: 'Only me' }));
    expect(screen.getByRole('button', { name: 'Add for only me' })).toBeTruthy();
    await userEvent.click(screen.getByRole('radio', { name: 'Team' }));
    await userEvent.click(screen.getByRole('button', { name: 'Add for the team' }));
    expect(await screen.findByText('Only your team can see it')).toBeTruthy();
    expect(sent()).toEqual([['/v0/crm/team/edits', { changes: [{ op: 'set', subject: { id: HALYARD.id }, predicate: 'domain', value: 'halyard.example' }] }]]);

    cleanup();
    show(spaces('team', 'me'), <NewEntry open kind="company" onClose={() => {}} />);
    expect(await screen.findByRole('button', { name: 'Add for the team' })).toBeTruthy();
    // Back to where a new tab starts, for the tests after this one.
    await userEvent.click(screen.getByRole('radio', { name: 'All members' }));
  });

  it('never offers more eyes than the entry itself has', async () => {
    show(spaces('team', 'me'), <EditFact entity={FUND} predicate="domain" />);
    await screen.findByLabelText('Domain');
    expect(choices()).toEqual(['Team', 'Only me']);
    cleanup();
    show(spaces('team', 'me'), <EditFact entity={ref('local:company:uaaaaaaaaaa-1', 'Mine')} predicate="domain" />);
    expect(await screen.findByRole('button', { name: 'Save' })).toBeTruthy();
    expect(screen.queryByRole('radiogroup')).toBeNull();
  });

  it('changes and removes a private fact where it is kept', async () => {
    const fact = VIEW.facts[2]!;
    const sent = show(spaces('team', 'me'), <EditFact entity={HALYARD} fact={fact} />);
    const field = await screen.findByRole('textbox', { name: 'Founded' });
    expect(screen.queryByRole('radiogroup')).toBeNull();
    await userEvent.clear(field);
    await userEvent.type(field, '2022');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent().map(([path]) => path)).toEqual(['/v0/crm/team/edits']));
  });

  it('lets a member who may only suggest add for themself', async () => {
    const you = { ...FIRM.you, can: { suggest: true }, spaces: ['me' as const] };
    show({ ...FIRM, you }, <EditFact entity={HALYARD} predicate="domain" />);
    expect(await screen.findByRole('button', { name: 'Suggest' })).toBeTruthy();
    await userEvent.click(screen.getByRole('radio', { name: 'Only me' }));
    expect(screen.getByRole('button', { name: 'Add for only me' })).toBeTruthy();
    await userEvent.click(screen.getByRole('radio', { name: 'All members' }));
  });

  it('stays as it was on a server from before this', async () => {
    show(FIRM, <EditFact entity={HALYARD} predicate="domain" />);
    expect(await screen.findByRole('button', { name: 'Save' })).toBeTruthy();
    expect(screen.queryByRole('radiogroup')).toBeNull();
  });
});
