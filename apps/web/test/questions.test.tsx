/** Questions installed on a graph (docs/TEMPLATES.md), drawn from the same files as the server's tests. */
import { readFileSync } from 'node:fs';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it } from 'vitest';
import { AppRoutes } from '../src/App';
import { createClient, type EntityView, type GraphQuestion, type QuestionTemplate, type TemplatePreview } from '../src/api';
import { clearCache } from '../src/lib/hooks';
import { HOME } from '../src/lib/servers';
import { ServerProvider } from '../src/lib/session';
import { readKept, viewHref } from '../src/lib/views';
import { PREDICATES, fact, mockFetch, ref } from './fixtures';

type File = Omit<QuestionTemplate, 'questions'> & { version: 1; questions: Omit<QuestionTemplate['questions'][number], 'revision'>[] };
interface Case { name: string; template: string; question: string; values: Record<string, string | number>; request: GraphQuestion }
const read = (name: string) => readFileSync(`../../contracts/templates/core/${name}`, 'utf8');
const file = (name: string) => JSON.parse(read(name)) as File;
const FILLED = (JSON.parse(read('filled.json')) as { cases: Case[] }).cases;

const installed = (f: File, more: Partial<QuestionTemplate['questions'][number]> = {}): QuestionTemplate => ({ ...f, questions: f.questions.map((q) => ({ ...q, revision: 'r1', ...more })) });
/** What the server does with values. The real one is tested in apps/api. */
const fill = (v: unknown, values: Record<string, unknown>): unknown => {
  if (Array.isArray(v)) return v.map((x) => fill(x, values));
  if (typeof v !== 'object' || v === null) return v;
  if ('input' in v) return values[v.input as string];
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x, values)]));
};
const refuse = (status: number, body: object) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const found = ref('rbx:thing:found', 'What was found');
const asRef = (id: string) => ref(id, id.split(':')[2]!);

interface Setup {
  truncated?: boolean;
  empty?: boolean;
  owner?: boolean;
  view?: EntityView;
  routes?: Parameters<typeof mockFetch>[0];
}
function open(path: string, templates: QuestionTemplate[], { truncated = false, empty = false, owner = false, view, routes = {} }: Setup = {}) {
  const m = mockFetch({
    // First, so that these are found first, and last, so that they win.
    ...routes,
    'GET /v0/server': () => ({
      rebox: 'v0',
      name: 'Web',
      kinds: ['person', 'company', 'startup', 'backer', 'poem', 'motif', 'book', 'concept', 'vessel', 'harbour'],
      access: 'public',
      you: owner ? { role: 'user', id: 'u', name: 'Ann', can_read: true, can: { vocabulary: true } } : { role: 'anonymous', can_read: true, can: {} },
    }),
    'GET /v0/predicates': () => PREDICATES,
    'GET /v0/entities?*': () => [asRef('rbx:poem:last-ferry')],
    ...(view
      ? {
          [`GET /v0/entities/${encodeURIComponent(view.id)}/wiki*`]: () => ({ content_md: null, can_generate: false, public: true }),
          [`GET /v0/entities/${encodeURIComponent(view.id)}/timeline*`]: () => ({ events: [], next: null }),
          'GET /v0/entities/*': () => view,
        }
      : {}),
    'GET /v0/search*': () => [{ ...ref('rbx:startup:linden', 'Linden'), score: 1 }],
    'POST /v0/query': () => ({ results: [], next: null }),
    'GET /v0/questions': () => ({ templates }),
    'POST /v0/questions/fill': (body) => {
      const b = body as { template: string; question: string; revision: string; values: Record<string, unknown> };
      const q = templates.find((t) => t.id === b.template)!.questions.find((x) => x.id === b.question)!;
      const request = fill(q.question, { ...Object.fromEntries(q.inputs.flatMap((i) => ('default' in i ? [[i.id, i.default]] : []))), ...b.values });
      return { request, block: { show: 'connections', title: q.title, question: request } };
    },
    'POST /v0/graph': (body) => ({
      op: (body as GraphQuestion).op,
      as_of: '2026-12-26T00:00:00.000Z',
      truncated,
      results: empty ? [] : [{ entity: found, facts: [fact({ predicate: 'based_in', subject: asRef('rbx:thing:left'), object: found }), fact({ predicate: 'based_in', subject: asRef('rbx:thing:right'), object: found })] }],
    }),
    ...routes,
  });
  render(
    <ServerProvider serverKey={HOME} client={createClient({ fetch: m.fetch })}>
      <MemoryRouter initialEntries={[path]}>
        <AppRoutes />
      </MemoryRouter>
    </ServerProvider>,
  );
  const sent = (url: string) => m.calls.filter((c) => c.url === url).map((c) => c.body);
  return { asked: () => sent('/v0/graph') as GraphQuestion[], fills: () => sent('/v0/questions/fill'), sent };
}
const link = (template: string, question: string, values: Record<string, string | number> = {}, revision = 'r1') =>
  `/explore?${new URLSearchParams({ op: 'ask', q: `${template}.${question}`, v: revision, ...Object.fromEntries(Object.entries(values).map(([k, v]) => [`in.${k}`, String(v)])) })}`;
const shownQuery = async () => {
  await userEvent.click(screen.getByRole('button', { name: 'Query' }));
  return JSON.parse(((await screen.findByLabelText('Query JSON')) as HTMLTextAreaElement).value) as unknown;
};

beforeEach(() => {
  localStorage.clear();
  clearCache();
});

describe('a question in Explore', () => {
  it.each(FILLED)('asks exactly the request it shows: $name', async ({ template, question, values, request }) => {
    const f = file(template);
    const { asked } = open(link(f.id, question, values), [installed(f)]);
    await screen.findByText('1 result');
    expect(asked()).toEqual([request]);
    expect(await shownQuery()).toEqual(request);
  });

  it('draws the inputs of a graph whose words it has never seen', async () => {
    const renamed = JSON.parse(read('ventures.json').replaceAll('startup', 'vessel').replaceAll('backer', 'harbour').replaceAll('backed_by', 'moors_at')) as File;
    const { asked } = open(link('ventures', 'shared_harbours', { left: 'rbx:vessel:a' }), [installed(renamed)]);
    expect(await screen.findByText('Fill in “Compare with” to see an answer.')).toBeTruthy();
    expect(asked()).toEqual([]);
    await userEvent.type(screen.getByRole('combobox', { name: 'Compare with' }), 'lin');
    await userEvent.click(await screen.findByRole('option', { name: /Linden/ }).then((o) => within(o).getByText('Linden')));
    await waitFor(() => expect(asked().at(-1)).toEqual({ op: 'shared', from: 'rbx:vessel:a', to: 'rbx:startup:linden', predicates: ['moors_at'] }));
  });

  it('keeps an emptied text apart from its default, and waits for a whole year', async () => {
    const f = file('founders.json');
    const { asked, fills } = open(link(f.id, 'former_colleagues', { employer: 'rbx:company:a', since: 2021, until: 2024 }), [installed(f)]);
    await screen.findByText('1 result');
    const role = screen.getByLabelText('Job title contains') as HTMLInputElement;
    expect(role.value).toBe('engineer');
    fireEvent.change(role, { target: { value: '' } });
    expect(await screen.findByText(/Fill in “Job title contains”/)).toBeTruthy();
    expect(role.value).toBe('');
    fireEvent.change(role, { target: { value: 'designer' } });
    fireEvent.change(screen.getByLabelText('Founded from'), { target: { value: '202' } });
    expect(await screen.findByText(/four-digit year in “Founded from”/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Founded from'), { target: { value: '2022' } });
    await waitFor(() => expect(asked()).toHaveLength(2));
    expect(fills().at(-1)).toMatchObject({ values: { role: 'designer', since: 2022, until: 2024 } });
  });

  it('says next to the input what the server would not take, and asks nothing', async () => {
    const f = file('founders.json');
    const { asked } = open(link(f.id, 'former_colleagues', { employer: 'rbx:company:a', since: 1500, until: 2024 }), [installed(f)], {
      routes: { 'POST /v0/questions/fill': () => refuse(400, { error: 'invalid_values', message: 'no', issues: [{ path: 'values.since', message: 'must be a year from 1900 to 2100' }] }) },
    });
    expect(await screen.findByText('This must be a year from 1900 to 2100.')).toBeTruthy();
    expect(screen.getByLabelText('Founded from').getAttribute('aria-invalid')).toBe('true');
    expect(asked()).toEqual([]);
  });

  it('labels a partial answer, and an empty one', async () => {
    open(link('founder_search', 'seed_firms'), [installed(file('founders.json'))], { truncated: true, empty: true });
    expect(await screen.findByText(/reached its limit/)).toBeTruthy();
    expect(screen.getByText(/No matches/)).toBeTruthy();
  });
});

it('points each arrow of a path the way its link goes', async () => {
  const [raven, theme, book] = ['rbx:poem:raven', 'rbx:concept:isolation', 'rbx:book:frankenstein'].map(asRef) as [ReturnType<typeof asRef>, ReturnType<typeof asRef>, ReturnType<typeof asRef>];
  open(`/explore?op=path&from=${raven.id}&to=${book.id}`, [], {
    routes: {
      'POST /v0/graph': () => ({
        op: 'path',
        as_of: '2026-12-26T00:00:00.000Z',
        truncated: false,
        results: [{ entity: book, facts: [fact({ predicate: 'explores', subject: raven, object: theme }), fact({ predicate: 'explores', subject: book, object: theme })] }],
      }),
    },
  });
  expect((await screen.findByText('2 links', { selector: 'h3' })).closest('aside')!.querySelector('.proof-trail')!.textContent).toBe('raven → isolation ← frankenstein');
});

describe('what was kept keeps its meaning', () => {
  it('saves the question itself, and asks the same after the installed one changes', async () => {
    const f = file('literature.json');
    const values = { left: 'rbx:poem:last-ferry', right: 'rbx:poem:station-clock' };
    const first = open(link('literature', 'shared_motifs', values), [installed(f)]);
    await screen.findByText('1 result');
    await userEvent.click(screen.getByRole('button', { name: 'Save view' }));
    const dialog = await screen.findByRole('dialog');
    expect((within(dialog).getByLabelText('Name') as HTMLInputElement).value).toBe('last-ferry · Which motifs do two poems share?');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save view' }));
    await screen.findByRole('button', { name: 'Edit view' });
    const kept = readKept()[0]!;
    expect(kept.params).not.toContain('literature');
    cleanup();
    clearCache();
    const again = open(viewHref(kept), [installed({ ...f, questions: [{ ...f.questions[0]!, question: { op: 'similar', from: { input: 'left' } } }] }, { revision: 'r2' })]);
    await screen.findByText('1 result');
    expect(again.asked()).toEqual([first.asked()[0]]);
  });

  it('does not fill in a link that was made for an earlier question', async () => {
    const f = file('works.json');
    const { asked, fills } = open(link('works_by_theme', 'works_by_theme', { theme: 'rbx:concept:sea' }, 'r0'), [installed(f)]);
    const now = await screen.findByRole('button', { name: 'Ask it as it is now' });
    expect(fills()).toEqual([]);
    await userEvent.click(now);
    await screen.findByText('1 result');
    expect(asked()).toHaveLength(1);
  });

  it('says why a question cannot be asked any more, or that it is gone', async () => {
    const f = file('works.json');
    const { fills } = open(link('works_by_theme', 'similar_works', { work: 'rbx:poem:a' }), [installed(f, { issues: [{ path: 'question.predicates.0', message: 'unknown or unavailable relationship "explores"' }] })]);
    expect(await screen.findByText(/unavailable relationship "explores"/)).toBeTruthy();
    expect(fills()).toEqual([]);
    cleanup();
    clearCache();
    open(link('gone', 'gone'), [installed(f)]);
    expect(await screen.findByText(/not on this graph any more/)).toBeTruthy();
  });

  it('leaves the built-in filters and their links as they were', async () => {
    const { asked } = open('/explore?op=shared&from=rbx:person:a&to=rbx:person:b&rel=founded', [installed(file('literature.json'))]);
    await screen.findByText('1 result');
    expect(asked()).toEqual([{ op: 'shared', from: 'rbx:person:a', to: 'rbx:person:b', predicates: ['founded'], limit: 100 }]);
    expect(screen.getByRole('tab', { name: 'Questions' })).toBeTruthy();
  });

  it('shows no questions on a server without them', async () => {
    open('/explore', [], { routes: { 'GET /v0/questions': () => refuse(404, { error: 'not_found' }) } });
    await screen.findByText('1 result');
    expect(screen.queryByRole('tab', { name: 'Questions' })).toBeNull();
  });
});

describe('on the page of an entry', () => {
  const page = (id: string, facts: EntityView['facts'] = []): EntityView => ({ ...asRef(id), merged_from: [], facts, incoming: [] });
  const poem = page('rbx:poem:raven', [fact({ predicate: 'explores', subject: asRef('rbx:poem:raven'), object: asRef('rbx:concept:loss') })]);

  it('asks about that entry, in place of the built-in section that asks the same', async () => {
    const { asked } = open('/e/rbx:poem:raven', [installed(file('works.json'))], { view: poem });
    const section = await screen.findByRole('region', { name: 'Works with the same themes' });
    expect(within(section).getByText('What was found')).toBeTruthy();
    expect(asked()).toEqual([{ op: 'similar', from: 'rbx:poem:raven', predicates: ['explores'], kinds: ['book', 'poem'] }]);
    expect(screen.queryByText('Shared themes')).toBeNull();
    const all = new URLSearchParams(within(section).getByRole('link', { name: 'See all' }).getAttribute('href')!.split('?')[1]);
    expect(Object.fromEntries(all)).toEqual({ op: 'ask', q: 'works_by_theme.similar_works', v: 'r1', 'in.work': 'rbx:poem:raven' });
  });

  it('asks for what the page cannot know', async () => {
    const { asked } = open('/e/rbx:startup:bracken', [installed(file('ventures.json'))], { view: page('rbx:startup:bracken') });
    const section = await screen.findByRole('region', { name: 'Shared backers' });
    expect(asked()).toEqual([]);
    await userEvent.type(within(section).getByRole('combobox', { name: 'Compare with' }), 'lin');
    await userEvent.click(await screen.findByText('Linden'));
    expect(await within(section).findByText('What was found')).toBeTruthy();
    expect(asked()).toEqual([FILLED[0]!.request]);
  });

  it('names the defaults and conditions behind an answer', async () => {
    const f = file('works.json');
    const [q] = f.questions.filter((x) => x.profile?.input === 'work');
    q!.inputs = [
      ...q!.inputs,
      { id: 'since', type: 'year', label: 'From', default: 2015 },
      { id: 'level', type: 'choice', label: 'Level', options: [{ value: 'hi', label: 'High & dry' }, { value: 'lo' }], default: 'hi' },
    ];
    open('/e/rbx:poem:raven', [installed(f)], { view: poem });
    const section = await screen.findByRole('region', { name: 'Works with the same themes' });
    expect(within(section).getByText('From: 2015 · Level: High & dry')).toBeTruthy();
    // Nothing is left out by the file itself, so its title is not repeated.
    expect(within(section).queryByText(q!.title)).toBeNull();
    cleanup();
    clearCache();
    const founders = file('founders.json');
    const left = founders.questions.find((x) => x.profile)!;
    open('/e/rbx:company:halyard', [installed(founders)], { view: page('rbx:company:halyard') });
    const former = await screen.findByRole('region', { name: left.profile!.title });
    expect(within(former).getByText(left.title)).toBeTruthy();
    expect(within(former).getByText('Job title contains: engineer')).toBeTruthy();
    expect(within(former).getByRole('textbox', { name: 'Founded from' })).toBeTruthy();
  });

  it('keeps the built-in section, and takes no room for nothing', async () => {
    open('/e/rbx:poem:raven', [installed(file('ventures.json'))], { view: poem });
    expect(await screen.findByText('Shared themes')).toBeTruthy();
    expect(screen.queryByText('Shared backers')).toBeNull();
    cleanup();
    clearCache();
    open('/e/rbx:poem:raven', [installed(file('works.json'))], { view: poem, empty: true });
    await screen.findByText('Find similar');
    await waitFor(() => expect(screen.queryByText('Works with the same themes')).toBeNull());
  });
});

describe('adding a question file', () => {
  const PREVIEW: TemplatePreview = {
    id: 'ventures',
    name: 'Startups and backers',
    state: 'new',
    kinds: { adds: [{ id: 'startup', one: 'Startup', many: 'Startups' }, { id: 'backer', one: 'Backer', many: 'Backers' }], has: [] },
    fields: { adds: [{ id: 'backed_by', label: 'Backed by', subject_kinds: ['startup'], object_kind: 'backer' }], widens: [], has: [] },
    questions: [{ id: 'shared_backers', title: 'Which backers do two startups share?', state: 'new', pages: ['startup'] }],
    removes: [],
    basis: 'b1',
  };
  const paste = async (text: string) => {
    await userEvent.click(await screen.findByRole('button', { name: 'Add questions' }));
    fireEvent.change(await screen.findByLabelText('Or paste it here'), { target: { value: text } });
    await userEvent.click(screen.getByRole('button', { name: 'Preview' }));
  };

  it('shows what would be added, and adds only that', async () => {
    let stale = true;
    const { sent } = open('/settings/questions', [], {
      owner: true,
      routes: {
        'POST /v0/admin/question-templates/preview': () => PREVIEW,
        'POST /v0/admin/question-templates': () => {
          if (!stale) return { state: 'new' };
          stale = false;
          return refuse(409, { error: 'stale_preview', message: 'x', preview: { ...PREVIEW, basis: 'b2' } });
        },
      },
    });
    await paste(read('ventures.json'));
    expect(await screen.findByText('Links Startups to Backers')).toBeTruthy();
    expect(screen.getByText('New · shown on the pages of Startups')).toBeTruthy();
    expect(sent('/v0/admin/question-templates')).toEqual([]);
    await userEvent.click(screen.getByRole('button', { name: 'Add to this graph' }));
    expect(await screen.findByText(/graph changed after you looked/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Add to this graph' }));
    expect(await screen.findByText('Startups and backers added')).toBeTruthy();
    await waitFor(() => expect(screen.queryByText('Links Startups to Backers')).toBeNull());
    expect(sent('/v0/admin/question-templates')).toEqual(['b1', 'b2'].map((basis) => ({ template: file('ventures.json'), basis })));
  });

  it('lists conflicts by their place, and changes nothing', async () => {
    const { sent } = open('/settings/questions', [], {
      owner: true,
      routes: {
        'POST /v0/admin/question-templates/preview': () =>
          refuse(400, { error: 'invalid_template', message: 'no', issues: [{ path: 'vocabulary.predicates.0', message: 'backed_by holds text here' }] }),
      },
    });
    await paste('{');
    expect(await screen.findByText('This is not a complete JSON file.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Or paste it here'), { target: { value: read('ventures.json') } });
    await userEvent.click(screen.getByRole('button', { name: 'Preview' }));
    expect(await screen.findByText('vocabulary.predicates.0')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add to this graph' })).toBeNull();
    expect(sent('/v0/admin/question-templates')).toEqual([]);
  });

  it('is not offered to a reader', async () => {
    open('/settings/questions', [installed(file('ventures.json'))]);
    expect(await screen.findByText('Sign in to change your settings')).toBeTruthy();
    expect(screen.queryByText('Add questions')).toBeNull();
  });
});
