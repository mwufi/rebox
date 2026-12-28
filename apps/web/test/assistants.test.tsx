import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient, type Assistant, type ServerCard } from '../src/api';
import { clearCache } from '../src/lib/hooks';
import { HOME } from '../src/lib/servers';
import { ServerProvider } from '../src/lib/session';
import { SettingsPage } from '../src/pages/Settings';
import { whatHappened } from '../src/pages/settings/SecurityLog';
import { Toaster } from '../src/ui';
import { mockFetch } from './fixtures';

const CARD = (team: boolean, access: ServerCard['access']): ServerCard => ({
  rebox: 'v0',
  name: 'Harbor Ventures',
  description: null,
  access,
  kinds: ['company'],
  you: { role: 'user', can_read: true, id: 'ines', name: 'Ines', graph_role: team ? 'editor' : 'member', layers: [], can: { suggest: true, publish: team, team, review: false, vocabulary: false, manage: false, remove: false } },
});
const OLD: Assistant = { id: 'a1', name: 'Cursor', sees: 'everyone', writes: false, created_at: '2026-12-01T00:00:00Z', last_used_at: null };

beforeEach(() => clearCache());

function open(team = true, access: ServerCard['access'] = 'private') {
  let list = [OLD];
  const sent = vi.fn();
  const m = mockFetch({
    'GET /v0/server': () => CARD(team, access),
    'GET /v0/me/assistants': () => list,
    'POST /v0/me/assistants': (body: unknown) => {
      sent(body);
      list = [{ ...OLD, id: 'a2', ...(body as object) }, ...list];
      return { ...list[0], key: 'rbxa_KEY' };
    },
    'DELETE /v0/me/assistants/a1': () => {
      list = list.filter((a) => a.id !== 'a1');
      return { id: 'a1' };
    },
  });
  render(
    <ServerProvider serverKey={HOME} client={createClient({ fetch: m.fetch })}>
      <MemoryRouter initialEntries={['/settings/assistants']}>
        <Routes>
          <Route path="/settings/:tab" element={<SettingsPage />} />
        </Routes>
      </MemoryRouter>
      <Toaster />
    </ServerProvider>,
  );
  return { sent, user: userEvent.setup() };
}

describe('Assistants', () => {
  it('starts at what everyone sees; seeing more, and adding notes, is asked for', async () => {
    const { sent, user } = open();
    await user.click(await screen.findByRole('button', { name: 'Connect an assistant' }));
    await user.click(await screen.findByRole('button', { name: /^Make a key/ }));
    const dialog = await screen.findByRole('dialog');
    expect((within(dialog).getByRole('radio', { name: /^All members/ }) as HTMLInputElement).checked).toBe(true);
    expect(within(dialog).queryByRole('checkbox')).toBeNull();
    await user.click(within(dialog).getByRole('radio', { name: /^Team/ }));
    await user.click(within(dialog).getByRole('checkbox', { name: /add notes/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Make a key' }));
    expect(((await screen.findByLabelText('Command')) as HTMLInputElement).value).toBe(
      `claude mcp add --transport http harbor-ventures ${window.location.origin}/mcp --header "Authorization: Bearer rbxa_KEY"`,
    );
    expect(sent).toHaveBeenCalledWith({ name: 'Claude', sees: 'team', writes: true });
  });

  it('gives one that can sign in the address alone, which on a public graph is the one that asks who you are', async () => {
    const { user } = open(true, 'public');
    await user.click(await screen.findByRole('button', { name: 'Connect an assistant' }));
    expect(((await screen.findByLabelText('Address')) as HTMLInputElement).value).toBe(`${window.location.origin}/mcp/me`);
  });

  it('does not offer the Team space to somebody outside it', async () => {
    const { user } = open(false);
    await user.click(await screen.findByRole('button', { name: 'Connect an assistant' }));
    await user.click(await screen.findByRole('button', { name: /^Make a key/ }));
    expect((await screen.findAllByRole('radio')).length).toBe(2);
    expect(screen.queryByRole('radio', { name: /^Team/ })).toBeNull();
  });

  it('ends one', async () => {
    const { user } = open();
    await user.click(await screen.findByRole('button', { name: 'End Cursor' }));
    await waitFor(() => expect(screen.queryByText('Cursor')).toBeNull());
  });

  it('is in the security log in plain words', () => {
    const event = { id: 1, at: '', actor: { id: 'ines', name: 'Ines' }, target: null, address: null } as never as Parameters<typeof whatHappened>[0];
    expect(whatHappened({ ...event, action: 'assistant.connected', detail: { name: 'Claude', sees: 'team', writes: true } })).toBe('connected the assistant Claude, which sees the Team space and can add notes and views and suggest changes');
    expect(whatHappened({ ...event, action: 'assistant.connected', detail: { name: 'Claude', sees: 'team', writes: false, from: 'claude.ai' } })).toBe('connected the assistant Claude from claude.ai, which sees the Team space');
    expect(whatHappened({ ...event, action: 'assistant.ended', detail: { name: 'Claude', reason: 'token_reused' } })).toMatch(/^lost the assistant Claude: its token was used twice/);
    expect(whatHappened({ ...event, action: 'assistant.ended', detail: { name: 'Claude' } })).toBe('ended the assistant Claude');
  });
});
