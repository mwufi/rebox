import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it } from 'vitest';
import { createClient, type GraphAnswer, type GraphQuestion, type Predicate, type SourceRecord } from '../src/api';
import { ExploreResults } from '../src/components/ExploreResults';
import { choices, makeQuestion, readQuestion } from '../src/lib/explore';
import { clearCache } from '../src/lib/hooks';
import { HOME } from '../src/lib/servers';
import { ServerProvider } from '../src/lib/session';
import { readKept, viewHref } from '../src/lib/views';
import ExplorePage from '../src/pages/Explore';
import { PREDICATES, fact, mockFetch, ref } from './fixtures';

const person = ref('rbx:person:joy', 'Joy');
const peer = ref('rbx:person:finn', 'Finn');
const company = ref('rbx:company:bay', 'Bay');
const work = fact({ predicate: 'worked_at', subject: person, object: company, value: { title: 'Engineer' }, valid_to: '2020-03-14' });
const clock = '2026-12-23T03:40:00.000Z';

/** What a server adds to the two accounts; an older one adds nothing. */
let evidence: { first?: Partial<SourceRecord>; second?: Partial<SourceRecord> } = {};
const never = { due_at: null, next_run_at: null, failed_at: null, failure: null };

function open(path: string, truncated = false) {
  const m = mockFetch({
    'GET /v0/server': () => ({
      rebox: 'v0',
      name: 'Web',
      kinds: ['person', 'company'],
      access: 'public',
      you: { role: 'anonymous', can_read: true, can: {} },
    }),
    'GET /v0/predicates': () => PREDICATES,
    'GET /v0/entities*': () => [person, company],
    'POST /v0/query': () => ({ results: [person, peer], next: null }),
    'POST /v0/evidence': () => ({
      sources: [
        { fact: work, verdict: 'selected', checked_at: clock, ...evidence.first },
        { fact: { ...work, value: { title: 'Director' }, source: 'github' }, verdict: 'differs', superseded: true, ...evidence.second },
      ],
      next: null,
    }),
    'POST /v0/graph': (body) => {
      const q = body as GraphQuestion;
      const results =
        q.op === 'monitor' && q.since
          ? []
          : [{ entity: person, facts: [work], ...(q.op === 'monitor' && { event_at: work.valid_to, noticed_at: clock }) }];
      return { op: q.op, as_of: clock, truncated, results };
    },
  });
  render(
    <ServerProvider serverKey={HOME} client={createClient({ fetch: m.fetch })}>
      <MemoryRouter initialEntries={[path]}>
        <ExplorePage />
      </MemoryRouter>
    </ServerProvider>,
  );
  return () => m.calls.filter((c) => c.url === '/v0/graph').map((c) => c.body as GraphQuestion);
}

beforeEach(() => {
  localStorage.clear();
  clearCache();
  evidence = {};
});

describe('Explore', () => {
  it('keeps consecutive edits on one role and runs the JSON the user sees', async () => {
    const questions = open('/explore?via=' + company.id);
    await screen.findByText('1 result');
    fireEvent.change(screen.getByLabelText('Previous role'), { target: { value: 'engineer' } });
    fireEvent.change(screen.getByLabelText('Founded since'), { target: { value: '2023' } });
    await waitFor(() =>
      expect(questions().at(-1)).toMatchObject({
        op: 'discover',
        find: 'person',
        where: [
          { edge: { past: true, to: company.id, property: { name: 'title', contains: 'engineer' } } },
          { edge: { start_year: { from: 2023, fallback: 'founded_year' } } },
        ],
      }),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Query' }));
    const input = (await screen.findByLabelText('Query JSON')) as HTMLTextAreaElement;
    expect(JSON.parse(input.value)).toEqual(questions().at(-1));
    const custom = { op: 'shared', from: peer.id, to: person.id };
    fireEvent.change(input, { target: { value: JSON.stringify(custom) } });
    await userEvent.click(screen.getByRole('button', { name: 'Run query' }));
    await waitFor(() => expect(questions().at(-1)).toEqual(custom));
    expect(() => readQuestion('{"op":"remove"}')).toThrow();
  });

  it('opens the evidence for each match including disagreement and stale input', async () => {
    open('/explore');
    await userEvent.click(await screen.findByRole('button', { name: 'Source: By hand' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Inspect evidence' }));
    expect(await screen.findByText('Differs')).toBeTruthy();
    expect(screen.getByText(/Director/)).toBeTruthy();
    expect(screen.getByText('Checked')).toBeTruthy();
    expect(screen.getByText(/source has changed/)).toBeTruthy();
  });

  it.each<[string, typeof evidence, RegExp[], RegExp[]]>([
    ['a check that is due, and an attempt that failed', {
      first: { refresh: { ...never, state: 'due', due_at: clock, next_run_at: '2027-01-02T00:00:00.000Z', failed_at: '2026-12-25T00:00:00.000Z', failure: 'missing' } },
    }, [/Due now, next run/, /Tried again on .*the page was not there/, /Happened/], []],
    ['another title, which is a disagreement', { second: { difference: { conflicts: ['title', 'valid_from'], gaps: ['valid_to'] } } },
      [/^Disagrees$/, /Gives another title and start date\. Only one of the two accounts gives the end date/], [/^Differs$/, /Next check/]],
    ['less detail, which is not', { second: { difference: { conflicts: [], gaps: ['valid_to'] } } }, [/^Missing detail$/], [/^Disagrees$/]],
    ['a citation that nothing reads again', { first: { checked_at: null, refresh: { ...never, state: 'none' } } }, [/Not checked automatically/], [/Next check/]],
    ['checks that are turned off', { first: { refresh: { ...never, state: 'off' } } }, [/Turned off/], []],
  ])('shows %s', async (_what, answer, shown, hidden) => {
    evidence = answer;
    open('/explore');
    await userEvent.click(await screen.findByRole('button', { name: 'Source: By hand' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Inspect evidence' }));
    await screen.findByText(/source has changed/);
    const panel = document.querySelector('.source-records')!;
    const lines = [...panel.querySelectorAll('p, span, dt, dd')].map((e) => e.textContent!.trim());
    for (const text of shown) expect(lines.some((l) => text.test(l)), `${text} in ${lines.join(' | ')}`).toBe(true);
    for (const text of hidden) expect(lines.some((l) => text.test(l)), `no ${text}`).toBe(false);
  });

  it('saves a monitor, advances the read time using server time and reopens it', async () => {
    const questions = open('/explore?op=monitor&from=' + peer.id + '&days=all');
    await screen.findByText('1 result');
    await userEvent.click(screen.getByRole('button', { name: 'Save monitor' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'People who left' } });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save monitor' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Mark all read' }));
    expect(await screen.findByText(/No matching changes/)).toBeTruthy();
    expect(questions().at(-1)).toMatchObject({ op: 'monitor', event: 'ended', since: clock });
    const kept = readKept()[0]!;
    expect(viewHref(kept)).toContain('/explore?');
    expect(new URLSearchParams(kept.params).get('since')).toBe(clock);
    await userEvent.click(screen.getByText('Show earlier changes'));
    expect(await screen.findByText('1 result')).toBeTruthy();
  });

  it('preserves a custom network across a read and a reset', async () => {
    const q = { op: 'monitor', network: { ids: [person.id] }, event: 'ended', predicate: 'worked_at' };
    const requests = open('/explore?op=monitor&code=' + encodeURIComponent(JSON.stringify(q)));
    await screen.findByText('1 result');
    await userEvent.click(screen.getByRole('button', { name: 'Save monitor' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save monitor' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Mark all read' }));
    await waitFor(() => expect(requests().at(-1)).toEqual({ ...q, since: clock }));
    await userEvent.click(await screen.findByText('Show earlier changes'));
    await waitFor(() => expect(requests().at(-1)).toEqual(q));
  });

  it('never advances a partial monitor past unseen events', async () => {
    open('/explore?op=monitor&from=' + peer.id, true);
    await screen.findByText(/reached its limit/);
    await userEvent.click(screen.getByRole('button', { name: 'Save monitor' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save monitor' }));
    await screen.findByRole('button', { name: 'Edit monitor' });
    expect(screen.queryByText('Mark all read')).toBeNull();
  });
});

const edge = (id: string, object_kind: string): Predicate => ({
  id,
  subject_kinds: ['person'],
  object_kind,
  cardinality: 'many',
  meta: { filterable: true },
});
it('uses the vocabulary for filters and professional, literary and custom relationships', () => {
  const v = choices(
    [
      ...PREDICATES,
      edge('explores', 'concept'),
      edge('composed', 'poem'),
      edge('wrote', 'book'),
      edge('led', 'round'),
      edge('raised', 'round'),
      edge('took_part_in', 'round'),
      edge('managed_by', 'company'),
    ],
    ['person', 'book', 'poem', 'author', 'company', 'fund', 'round'],
  );
  expect(makeQuestion({ op: 'discover', preset: 'investors', stage: 'Seed', show: 'company' }, v).question).toMatchObject({
    from: { find: 'round', where: [{ attr: { predicate: 'stage', eq: 'Seed' } }] },
    paths: [[{ dir: 'in', predicates: ['led', 'took_part_in'] }], [{}, { dir: 'out', predicates: ['managed_by'] }]],
  });
  expect(makeQuestion({ op: 'shared', from: person.id, to: peer.id, show: 'person' }, v).question).toMatchObject({ kinds: ['person'] });
  const from = 'rbx:poem:raven';
  expect(makeQuestion({ op: 'similar', from }, v).question).toMatchObject({ predicates: ['explores'], kinds: ['book', 'poem'] });
  expect(makeQuestion({ op: 'discover', preset: 'themes', show: 'author' }, v).question).toMatchObject({
    paths: [
      [
        { dir: 'in', predicates: ['explores'] },
        { dir: 'in', predicates: ['wrote', 'composed'] },
      ],
    ],
  });
  expect(makeQuestion({ op: 'overlap', via: company.id, year: '2018' }, v).question).toMatchObject({
    during: { from: '2018-01-01', to: '2018-12-31' },
  });
  expect(makeQuestion({ op: 'overlap', via: company.id, year: '201' }, v).question).toBeUndefined();
  const custom = choices([edge('visits', 'place')], ['person', 'place']);
  expect(makeQuestion({ kind: 'person', edge: 'visits', via: 'rbx:place:park' }, custom).question).toMatchObject({
    find: 'person',
    where: [{ edge: { predicate: 'visits', to: 'rbx:place:park' } }],
  });
});

describe('a row', () => {
  const row = async (op: GraphAnswer['op'], match: Partial<GraphAnswer['results'][number]>) => {
    const m = mockFetch({ 'GET /v0/server': () => ({ rebox: 'v0', name: 'Web', kinds: ['person', 'company'], access: 'public', you: { role: 'anonymous', can_read: true, can: {} } }) });
    const other = { entity: peer, facts: [work], context: [fact({ predicate: 'knows', subject: peer, object: person })] };
    const answer: GraphAnswer = { op, as_of: clock, truncated: false, results: [{ entity: person, facts: [work], ...match }, ...(op === 'discover' ? [other] : [])] };
    render(
      <ServerProvider serverKey={HOME} client={createClient({ fetch: m.fetch })}>
        <MemoryRouter>
          <ExploreResults answer={answer} preset="custom" names={new Map()} />
        </MemoryRouter>
      </ServerProvider>,
    );
    return (await screen.findAllByRole('button', { name: /Joy/ }))[0]!;
  };

  it('says what matched when it has nothing related, though others do', async () => {
    expect((await row('discover', {})).textContent).toContain('Bay');
    expect(screen.getByRole('button', { name: /Finn/ }).textContent).toContain('Joy');
  });

  it('gives no end to an overlap that goes on', async () => {
    const now = { ...work, valid_to: null };
    const button = await row('overlap', { related: peer, overlap: { from: '2022-02-01T00:00:00.000Z', to: clock }, facts: [now, now] });
    expect(button.textContent).toContain('Since Feb 2022');
    expect(screen.queryByText(/Dec 2026/)).toBeNull();
  });
});
