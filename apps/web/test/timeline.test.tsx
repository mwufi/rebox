import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { createClient, type Fact, type Timeline, type Wiki } from '../src/api';
import { factWhen, handleOf } from '../src/lib/format';
import { ApiContext, clearCache } from '../src/lib/hooks';
import { Markdown, parseMarkdown } from '../src/lib/markdown';
import { TimelineView } from '../src/components/Timeline';
import { hostOf } from '../src/lib/format';
import { eventDate, eventSources, groupByYear, isCluster, sourceCount, type SourcedEvent } from '../src/lib/timeline';
import { EntityPage } from '../src/pages/Entity';
import { HOME } from '../src/lib/servers';
import { ServerProvider } from '../src/lib/session';
import { ODILE, PREDICATES, fact, mockFetch, ref } from './fixtures';

const quill = ref('rbx:company:quillwork', 'Quillwork');
const launch = ref('rbx:launch:quill-v1', 'Quillwork v1');

const TIMELINE: Timeline = {
  id: ODILE.id,
  next: null,
  events: [
    { key: 'fs', at: '2026-11-01T10:00:00.000Z', kind: 'first_seen', title: 'First seen in Rebox', predicate: 'name', other: null, fact: null, precision: 'time', headline: false, layer: 'public/hn' },
    {
      key: 'j', at: '2023-06-01T00:00:00.000Z', kind: 'joined', title: 'Joined Quillwork as CEO', predicate: 'worked_at', other: quill,
      fact: fact({ predicate: 'worked_at', object: quill, value: { title: 'CEO' }, valid_from: '2023-06-01T00:00:00.000Z', evidence: [{ url: 'https://example.com/post', author: 'odile' }], support: 2 }),
      precision: 'day', headline: false,
    },
    {
      key: 'p', at: '2023-03-14T17:04:00.000Z', kind: 'posted', title: 'Posted Quillwork v1', predicate: 'posted', other: launch,
      fact: fact({ predicate: 'posted', object: launch, valid_from: '2023-03-14T17:04:00.000Z', layer: 'public/hn', source: 'hn', source_ref: 'hn:story:1:posted:launch' }),
      precision: 'time', headline: true,
    },
    {
      key: 'f', at: '2023-01-01T00:00:00.000Z', kind: 'founded', title: 'Founded Quillwork', predicate: 'founded', other: quill,
      fact: fact({ predicate: 'founded', object: quill }), precision: 'year', headline: true,
    },
    {
      key: 'l', at: '2021-08-31T00:00:00.000Z', kind: 'left', title: 'Left Halyard Data', predicate: 'worked_at', other: ref('rbx:company:halyard', 'Halyard Data'),
      fact: fact({ predicate: 'worked_at' }), precision: 'day', headline: false,
    },
  ],
};

const WIKI: Wiki = {
  content_md:
    'Odile Fernsby is the CEO of Quillwork.[^1] Rebox doesn\'t know yet where she studied.\n\n## Career\n- Founded Quillwork in 2023.[^2]\n\n[^1]: [Wikidata Q1](https://www.wikidata.org/wiki/Q1)\n[^2]: [Hacker News item 1](https://news.ycombinator.com/item?id=1)\n',
  model: 'claude-haiku-5-5',
  generated_at: '2026-11-01T12:00:00.000Z',
  input_seq: 42,
  stale: true,
  can_generate: true,
  public: false,
};

function renderEntity(routes: Parameters<typeof mockFetch>[0], role: 'user' | 'admin' = 'user') {
  clearCache();
  const m = mockFetch({ 'GET /v0/server': () => ({ rebox: 'v0', name: 'R', description: null, access: 'public', kinds: [], you: { role, can_read: true } }), 'GET /v0/predicates': () => PREDICATES, 'GET /v0/entities/rbx%3Aperson%3Aodile': () => ODILE, ...routes });
  render(
    <ServerProvider serverKey={HOME} client={createClient({ fetch: m.fetch })}>
      <MemoryRouter initialEntries={['/e/rbx%3Aperson%3Aodile']}>
        <Routes>
          <Route path="/e/:id" element={<EntityPage />} />
        </Routes>
      </MemoryRouter>
    </ServerProvider>,
  );
  return m;
}

const notFoundWiki = () =>
  new Response(JSON.stringify({ error: 'not_found', message: 'no wiki for this entity yet', can_generate: true, public: false }), { status: 404 });

describe('timeline helpers', () => {
  it('groups by year in order and formats dates by precision', () => {
    expect(groupByYear(TIMELINE.events).map((g) => [g.year, g.events.length])).toEqual([['2026', 1], ['2023', 3], ['2021', 1]]);
    expect(eventDate(TIMELINE.events[3]!)).toEqual({ short: '', full: '2023' });
    expect(eventDate(TIMELINE.events[1]!).short).toBe('Jun 1');
    expect(eventDate(TIMELINE.events[2]!).full).toBe('Mar 14, 2023 · 17:04 UTC');
  });

  it('point-in-time predicates show one date, never a range to now', () => {
    const f = (p: Partial<Fact>) => ({ predicate: 'launched', valid_from: null, valid_to: null, ...p });
    expect(factWhen(f({ valid_from: '2018-06-28T17:23:50.000Z' }))).toEqual({ text: 'Jun 2018', current: false });
    expect(factWhen(f({ predicate: 'acquired', valid_from: '2023-01-15T00:00:00.000Z' }))).toEqual({ text: 'Jan 2023', current: false });
    expect(factWhen(f({ predicate: 'worked_at', valid_from: '2019-03-01T00:00:00.000Z' }))).toEqual({ text: 'Mar 2019 –', current: true });
    expect(factWhen(f({ predicate: 'worked_at', valid_from: '2019-03-01T00:00:00.000Z', valid_to: '2021-02-01T00:00:00.000Z' })).text).toBe('Mar 2019 – Feb 2021');
  });

  it('detects handle-only names from the ref hint or the identity facts', () => {
    expect(handleOf({ name: 'hdubugras', handle: 'hn' })).toBe('hn');
    expect(handleOf({ name: 'pg', facts: [{ predicate: 'hn_user', value: 'pg' }] })).toBe('hn');
    expect(handleOf({ name: 'Paul Graham', facts: [{ predicate: 'hn_user', value: 'pg' }] })).toBeNull();
  });
});

describe('markdown', () => {
  it('parses headings, lists and footnotes; renders only http(s) links', () => {
    const doc = parseMarkdown(WIKI.content_md);
    expect(doc.blocks.map((b) => b.type)).toEqual(['p', 'h', 'ul']);
    expect(doc.footnotes.map((f) => f.n)).toEqual(['1', '2']);
    const { container } = render(<Markdown source={'Bad [x](javascript:alert(1)) and <b>raw</b>.[^1]\n\n[^1]: [ok](https://ok.example)'} />);
    const links = [...container.querySelectorAll('a')].map((a) => a.getAttribute('href'));
    expect(links).not.toContain('javascript:alert(1)');
    expect(links).toContain('https://ok.example');
    expect(container.querySelector('b')).toBeNull();
    expect(container.textContent).toContain('<b>raw</b>');
  });
});

describe('EntityPage timeline and wiki', () => {
  it('renders a year-grouped timeline with linked entities, evidence and source badges', async () => {
    renderEntity({ 'GET /v0/entities/rbx%3Aperson%3Aodile/timeline': () => TIMELINE, 'GET /v0/entities/rbx%3Aperson%3Aodile/wiki?missing=null': notFoundWiki });
    const tl = await screen.findByRole('list', { name: 'Timeline, newest first' });
    expect(within(tl).getByText('2023')).toBeTruthy();
    const items = within(tl).getAllByRole('listitem').filter((li) => li.classList.contains('tl-event'));
    expect(items.map((li) => li.dataset.kind)).toEqual(['joined', 'posted', 'founded', 'left']);
    // Headline events are marked; the other entity is a link.
    expect(items[1]!.classList.contains('headline')).toBe(true);
    expect(items[0]!.classList.contains('headline')).toBe(false);
    expect(within(items[0]!).getByRole('link', { name: 'Quillwork' }).getAttribute('href')).toBe('/e/rbx%3Acompany%3Aquillwork');
    expect(within(items[1]!).getByRole('button', { name: /^Source: Hacker News/ })).toBeTruthy();
    // Year-precision events show no month/day.
    expect(items[2]!.querySelector('time')!.textContent).toBe('');
    await userEvent.click(within(items[0]!).getByRole('button', { name: /^Source:.* and 1 more$/ }));
    const panel = await screen.findByRole('dialog', { name: /^Source:/ });
    expect(within(panel).getByText('2 sources')).toBeTruthy();
    expect(within(panel).getByRole('link', { name: 'example.com' }).getAttribute('href')).toBe('https://example.com/post');
  });

  it('shows a cached wiki with footnotes, and regenerates for an admin', async () => {
    const fresh: Wiki = { ...WIKI, stale: false, content_md: 'New article.[^1]\n\n[^1]: [Wikidata Q1](https://www.wikidata.org/wiki/Q1)\n' };
    const m = renderEntity({
      'GET /v0/entities/rbx%3Aperson%3Aodile/timeline': () => TIMELINE,
      'GET /v0/entities/rbx%3Aperson%3Aodile/wiki?missing=null': () => WIKI,
      'POST /v0/entities/rbx%3Aperson%3Aodile/wiki': () => fresh,
    }, 'admin');
    const wiki = await screen.findByRole('region', { name: 'Article' });
    await waitFor(() => expect(within(wiki).getByText(/Odile Fernsby is the CEO/)).toBeTruthy());
    expect(within(wiki).getByRole('list', { name: 'Sources' }).textContent).toContain('Wikidata Q1');
    expect(within(wiki).getByRole('link', { name: 'Source 1' }).getAttribute('href')).toMatch(/#wiki-.*-fn-1$/);
    expect(within(wiki).getByText('New facts since')).toBeTruthy();

    await userEvent.click(within(wiki).getByRole('button', { name: 'Update' }));
    await waitFor(() => expect(within(wiki).getByText('New article.')).toBeTruthy());
    const posts = m.calls.filter((c) => c.method === 'POST' && c.url !== '/v0/graph');
    expect(posts.map((c) => c.url)).toEqual(['/v0/entities/rbx%3Aperson%3Aodile/wiki']);
    expect(within(wiki).getByRole('button', { name: 'Write again' })).toBeTruthy();
  });

  it('leaves out the article and the timeline when there is nothing to read or do', async () => {
    renderEntity({ 'GET /v0/entities/rbx%3Aperson%3Aodile/timeline': () => ({ events: [TIMELINE.events[0]!] }), 'GET /v0/entities/rbx%3Aperson%3Aodile/wiki?missing=null': notFoundWiki });
    expect(await screen.findByRole('heading', { level: 1, name: 'Odile Fernsby' })).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Timeline' })).toBeNull());
    expect(screen.queryByRole('region', { name: 'Article' })).toBeNull();
  });

  it('marks handle-only names with a hint', async () => {
    clearCache();
    const hn = { ...ODILE, name: 'odilef' };
    const m = mockFetch({
      'GET /v0/predicates': () => PREDICATES,
      'GET /v0/entities/rbx%3Aperson%3Aodile': () => hn,
      'GET /v0/entities/rbx%3Aperson%3Aodile/timeline': () => ({ events: [] }),
      'GET /v0/entities/rbx%3Aperson%3Aodile/wiki?missing=null': notFoundWiki,
    });
    render(
      <ApiContext.Provider value={createClient({ fetch: m.fetch })}>
        <MemoryRouter initialEntries={['/e/rbx%3Aperson%3Aodile']}>
          <Routes>
            <Route path="/e/:id" element={<EntityPage />} />
          </Routes>
        </MemoryRouter>
      </ApiContext.Provider>,
    );
    const h1 = await screen.findByRole('heading', { level: 1, name: /odilef/ });
    expect(within(h1).getByText('HN handle')).toBeTruthy();
  });
});

describe('Avatar', () => {
  it('allows http(s) portraits and distinguishes namesakes with stable local artwork', async () => {
    const { Avatar } = await import('../src/ui');
    const { container, rerender } = render(<Avatar entity={{ id: 'rbx:person:a', kind: 'person', name: 'Ada Lovelace', avatar: 'https://img.example/a.png' }} />);
    const img = container.querySelector('img')!;
    expect(img.getAttribute('src')).toBe('https://img.example/a.png');
    expect(img.getAttribute('referrerpolicy')).toBe('no-referrer');
    rerender(<Avatar entity={{ id: 'rbx:person:a', kind: 'person', name: 'Ada Lovelace', avatar: 'javascript:alert(1)' }} />);
    expect(container.querySelector('img')).toBeNull();
    const artwork = container.querySelector('svg')?.innerHTML;
    expect(artwork).toBeTruthy();
    rerender(<Avatar entity={{ id: 'rbx:person:a', kind: 'person', name: 'Ada' }} />);
    expect(container.querySelector('svg')?.innerHTML).toEqual(artwork);
    rerender(<Avatar entity={{ id: 'rbx:person:b', kind: 'person', name: 'Ada Lovelace' }} />);
    expect(container.querySelector('svg')?.innerHTML).not.toEqual(artwork);
  });
});

describe('clustered milestones (S18)', () => {
  const ms = (url: string, title: string) =>
    fact({ predicate: 'milestone', value: { title, kind: 'funding', url }, valid_from: '2025-12-18T00:00:00.000Z', layer: 'public/exa_ai', source: 'exa_ai' });
  const CLUSTER: SourcedEvent = {
    key: 'milestone-cluster|attr|milestone|a', at: '2025-12-18T00:00:00.000Z', kind: 'milestone', title: 'Known raised $9.7M led by Forerunner Ventures',
    predicate: 'milestone', other: null, fact: ms('https://vctavern.com/known', 'Known raised $9.7M led by Forerunner Ventures'), precision: 'day', headline: true,
    support: 3,
    sources: [
      { url: 'https://techcrunch.com/known', title: 'Known raised $9.7M from Forerunner, NFX, Pear VC', layer: 'public/exa_ai' },
      { url: 'https://www.whistlebuzz.com/known', title: 'Known raised $9.7M', layer: 'public/exa_ai' },
      { url: 'javascript:alert(1)', title: 'never a link', layer: 'public/exa_ai' },
      { url: 'https://vctavern.com/known', title: 'Known raised $9.7M led by Forerunner Ventures', layer: 'public/exa_ai' },
    ],
  };
  const SINGLE: SourcedEvent = {
    key: 'attr|milestone|b', at: '2025-12-18T00:00:00.000Z', kind: 'milestone', title: 'Known launched its beta', predicate: 'milestone', other: null,
    fact: ms('https://linkedin.com/posts/x', 'Known launched its beta'), precision: 'day', headline: true,
    support: 1, sources: [{ url: 'https://linkedin.com/posts/x', title: 'Known launched its beta', layer: 'public/exa_ai' }],
  };
  // a pre-S18 API response: no sources/support on milestones
  const LEGACY: SourcedEvent = { ...SINGLE, key: 'attr|milestone|c', sources: undefined, support: undefined };

  it('helpers: sources, counts, hosts', () => {
    expect(isCluster(CLUSTER) && !isCluster(SINGLE) && !isCluster(LEGACY)).toBe(true);
    expect(sourceCount(CLUSTER)).toBe(3);
    expect(eventSources(CLUSTER).map((s) => hostOf(s.url))).toEqual(['techcrunch.com', 'whistlebuzz.com', 'vctavern.com']);
    expect(eventSources(LEGACY)).toEqual([{ url: 'https://linkedin.com/posts/x', title: 'Known launched its beta', layer: 'public/exa_ai' }]);
    expect(sourceCount(LEGACY)).toBe(1);
  });

  it('a cluster names every report in its source panel; a single one links its title', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <TimelineView data={{ events: [CLUSTER, SINGLE, LEGACY], next: null }} />
      </MemoryRouter>,
    );
    const items = screen.getAllByRole('listitem').filter((li) => li.classList.contains('tl-event'));
    expect(items).toHaveLength(3);
    const [cluster, single, legacy] = items as [HTMLElement, HTMLElement, HTMLElement];
    expect(within(cluster).getByText('Known raised $9.7M led by Forerunner Ventures')).toBeTruthy();
    expect(within(cluster).getByText('Dec 18')).toBeTruthy();
    expect(within(cluster).queryByRole('link')).toBeNull();
    await user.click(within(cluster).getByRole('button', { name: /and 2 more$/ }));
    const list = await screen.findByRole('list', { name: 'Sources' });
    const links = within(list).getAllByRole('link');
    expect(links.map((a) => [a.textContent, a.getAttribute('href')])).toEqual([
      ['Known raised $9.7M from Forerunner, NFX, Pear VC', 'https://techcrunch.com/known'],
      ['Known raised $9.7M', 'https://www.whistlebuzz.com/known'],
      ['Known raised $9.7M led by Forerunner Ventures', 'https://vctavern.com/known'],
    ]);
    expect(links.every((a) => a.getAttribute('rel')?.includes('noopener'))).toBe(true);
    expect(within(list).getByText('techcrunch.com')).toBeTruthy();
    for (const li of [single, legacy]) expect(within(li).getByRole('link').getAttribute('href')).toBe('https://linkedin.com/posts/x');
  });
});
