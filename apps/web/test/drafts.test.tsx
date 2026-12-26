/** Asking in ordinary words, and what a person does with the draft. The server's reading is tested in apps/api. */
import { readFileSync } from 'node:fs';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it } from 'vitest';
import { AppRoutes } from '../src/App';
import { createClient, type QuestionDraft, type QuestionTemplate } from '../src/api';
import { clearCache } from '../src/lib/hooks';
import { HOME } from '../src/lib/servers';
import { ServerProvider } from '../src/lib/session';
import { PREDICATES, mockFetch, ref } from './fixtures';

const file = (name: string): QuestionTemplate => {
  const f = JSON.parse(readFileSync(`../../contracts/templates/${name}`, 'utf8')) as QuestionTemplate;
  return { ...f, questions: f.questions.map((q) => ({ ...q, revision: 'r1' })) };
};
const templates = [file('venture/founders.json'), file('venture/investors.json')];
const halyard = 'rbx:company:halyard';
const request = { op: 'discover' as const, find: 'person', where: [], limit: 100 };
const chosen = { template: 'founders', revision: 'r1', assumptions: ['“Halyard” was read as Halyard Data.'] };

let where = '';
function Address() {
  where = useLocation().search;
  return null;
}
function open(draft: QuestionDraft | ((text: string) => QuestionDraft), path = '/explore?op=ask&q=founders.colleagues') {
  const m = mockFetch({
    'GET /v0/server': () => ({ rebox: 'v0', name: 'Web', kinds: ['person', 'company'], access: 'public', you: { role: 'anonymous', can_read: true, can: {} } }),
    'GET /v0/predicates': () => PREDICATES,
    'GET /v0/entities?*': () => [ref(halyard, 'Halyard Data')],
    'GET /v0/search*': () => [],
    'POST /v0/query': () => ({ results: [], next: null }),
    'GET /v0/questions': () => ({ templates }),
    'POST /v0/questions/draft': (body) => (typeof draft === 'function' ? draft((body as { text: string }).text) : draft),
    'POST /v0/questions/fill': (body) => ({ request: { ...request, where: [{ name: JSON.stringify((body as { values: unknown }).values) }] }, block: {} }),
    'POST /v0/graph': () => ({ op: 'discover', as_of: '2026-12-26T00:00:00.000Z', truncated: false, results: [] }),
  });
  render(
    <ServerProvider serverKey={HOME} client={createClient({ fetch: m.fetch })}>
      <MemoryRouter initialEntries={[path]}>
        <AppRoutes />
        <Address />
      </MemoryRouter>
    </ServerProvider>,
  );
  return { sent: (url: string) => m.calls.filter((c) => c.url === url).map((c) => c.body as any), calls: m.calls };
}
async function say(words: string) {
  await userEvent.type(await screen.findByLabelText('Ask in your own words'), words);
  await userEvent.click(screen.getByRole('button', { name: 'Draft question' }));
  return within(await screen.findByRole('region', { name: 'Draft' }));
}
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;

beforeEach(() => {
  localStorage.clear();
  clearCache();
});

describe('a draft', () => {
  it('shows what was understood and asks nothing until told to', async () => {
    const { sent, calls } = open({ state: 'proposed', ...chosen, question: 'alumni_founders', values: { employer: halyard }, request });
    const draft = await say('Founders who used to work at Halyard');
    expect(draft.getByText('Who had a job here that ended and has founded a company?')).toBeTruthy();
    expect(draft.getByText('“Halyard” was read as Halyard Data.')).toBeTruthy();
    expect((await draft.findByLabelText('Query of the draft')).textContent).toContain('"op": "discover"');
    expect(sent('/v0/graph')).toEqual([]);
    expect(where).toBe('?op=ask&q=founders.colleagues');
    // The question under it, with its Query and Save view, is out of the way.
    expect(screen.queryByRole('button', { name: 'Query' })).toBeNull();
    await userEvent.click(button('Ask this'));
    await waitFor(() => expect(sent('/v0/graph')).toHaveLength(1));
    expect(sent('/v0/graph')[0].where[0].name).toBe(JSON.stringify({ employer: halyard }));
    expect(Object.fromEntries(new URLSearchParams(where))).toEqual({ op: 'ask', q: 'founders.alumni_founders', v: 'r1', 'in.employer': halyard });
    expect(calls.every((c) => c.method === 'GET' || /^\/v0\/(questions\/(draft|fill)|graph|query)$/.test(c.url))).toBe(true);
  });

  it('can be corrected first', async () => {
    const { sent } = open({ state: 'proposed', ...chosen, question: 'former_role_founders', values: { employer: halyard, role: 'engineer', since: 2021, until: 2024 }, request });
    await say('x');
    const role = screen.getByLabelText('Job title contains');
    await userEvent.clear(role);
    expect(button('Ask this').disabled).toBe(true);
    await userEvent.type(role, 'designer');
    await waitFor(() => expect(button('Ask this').disabled).toBe(false));
    await userEvent.click(button('Ask this'));
    await waitFor(() => expect(sent('/v0/graph')).toHaveLength(1));
    expect(JSON.parse(sent('/v0/graph')[0].where[0].name)).toEqual({ employer: halyard, role: 'designer', since: 2021, until: 2024 });
  });

  it('can be cancelled, which leaves everything as it was', async () => {
    const { sent } = open({ state: 'proposed', ...chosen, question: 'alumni_founders', values: { employer: halyard }, request });
    await say('x');
    await userEvent.click(button('Cancel'));
    expect(screen.queryByRole('region', { name: 'Draft' })).toBeNull();
    expect(await screen.findByLabelText('Person')).toBeTruthy();
    expect(sent('/v0/graph')).toEqual([]);
    expect(where).toBe('?op=ask&q=founders.colleagues');
  });

  it('offers the entries a name could be, and chooses none', async () => {
    const options = ['halyard', 'other'].map((x) => ({ id: `rbx:company:${x}`, kind: 'company', name: 'Halyard' }));
    open({ state: 'clarify', message: '', ...chosen, question: 'alumni_founders', values: {}, needs: [{ input: 'employer', message: '2 entries are called “Halyard”.', options }], try: [] });
    const draft = await say('x');
    expect(draft.getByText(/2 entries are called/)).toBeTruthy();
    expect(button('Ask this').disabled).toBe(true);
    await userEvent.click(draft.getByRole('button', { name: /Halyard\s*halyard/ }));
    await waitFor(() => expect(button('Ask this').disabled).toBe(false));
    expect(draft.queryByText(/2 entries are called/)).toBeNull();
  });

  it('leaves an unclear input empty even when the question has a default', async () => {
    open({ state: 'clarify', message: '', template: 'investors', revision: 'r1', question: 'stage_firms', values: {}, needs: [{ input: 'stage', message: '“late” is not one of the choices.' }], try: [] });
    const draft = await say('x');
    expect(draft.queryByText('Seed')).toBeNull();
    expect(button('Ask this').disabled).toBe(true);
  });

  it('says why there is none, and tries other words only when asked to', async () => {
    const { sent } = open((text) =>
      text === 'better words' ? { state: 'proposed', ...chosen, question: 'alumni_founders', values: { employer: halyard }, request } : { state: 'unsupported', reason: 'sequence', message: 'Cannot check the order.', try: ['better words'] },
    );
    const draft = await say('x');
    expect(draft.getByText('Cannot check the order.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Ask this' })).toBeNull();
    await userEvent.click(draft.getByRole('button', { name: 'better words' }));
    expect(await screen.findByRole('button', { name: 'Ask this' })).toBeTruthy();
    expect(sent('/v0/questions/draft')).toEqual([{ text: 'x' }, { text: 'better words' }]);
    expect(sent('/v0/graph')).toEqual([]);
  });

  it('shows text from the graph as text', async () => {
    open({ state: 'unsupported', reason: 'unknown', message: '<img src=x onerror=alert(1)>', try: [] });
    const draft = await say('x');
    expect(draft.getByText('<img src=x onerror=alert(1)>')).toBeTruthy();
    expect(document.querySelector('img[src="x"]')).toBeNull();
  });
});
