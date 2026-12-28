/**
 * Walks every route with every kind of caller (CONTRACTS §17): the status each gets, and that no
 * response a caller was not meant to see carries a word from a private layer. A new route must be
 * added to ROUTES; the first test fails until it is.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GRAPH_ROLES } from '../src/auth.js';
import { ADMIN, INGEST, nameClaim, setupApp, uid } from './helpers.js';

const t = setupApp({ env: 'prod' });
const closed = setupApp({ env: 'prod', config: { access: 'private' } });
const admin = { authorization: `Bearer ${ADMIN}` };
const tag = `${process.pid}`;

/** `seeing` is the owner asking to be answered as everyone is (X-Rebox-See): a visitor, except that a members-only graph lets them in. `asTeam` is the owner asking for what the team sees: allowed all an owner is, minus sight of their own space. */
const CALLERS = ['visitor', 'seeing', 'asTeam', 'member', 'editor', 'steward', 'owner', 'admin', 'ingest', 'bot'] as const;
type Caller = (typeof CALLERS)[number];
const headers = {} as Record<Caller, Record<string, string> | undefined>;

const TEAM_WORD = `teamsecret${tag}`;
const OWN_WORD = `ownsecret${tag}`;
const person = uid('person');
const deal = `local:company:t-walk-${tag}`;
const firm = `firm/walk${tag}`;

const everyone = [...CALLERS];
const signedIn: Caller[] = ['member', 'editor', 'steward', 'owner'];
const team: Caller[] = ['editor', 'steward', 'owner'];
const stewards: Caller[] = ['steward', 'owner', 'admin'];
/** Stewards of the Team space: the admin token is not a person, so it is not in it. */
const leads: Caller[] = ['steward', 'owner'];
const owners: Caller[] = ['owner', 'admin'];

interface Walk {
  route: string;
  allowed: Caller[];
  path?: string;
  /** About the caller's own space, which is out of sight as the team. */
  own?: true;
  /** Sent with an invalid body where the call would change something: past the role check it is a 400 or 404. */
  body?: unknown;
}
const ROUTES: Walk[] = [
  { route: 'GET /health', allowed: everyone },
  { route: 'GET /v0/server', allowed: everyone },
  { route: 'GET /v0/server/proof', allowed: everyone },
  { route: 'GET /v0/templates', allowed: everyone },
  { route: 'GET /v0/questions', allowed: everyone },
  { route: 'POST /v0/questions/fill', allowed: everyone },
  { route: 'POST /v0/questions/draft', allowed: everyone, body: { text: `Founders who used to work at ${TEAM_WORD}` } },
  { route: 'GET /v0/question-templates/:id', allowed: everyone },
  { route: 'POST /v0/admin/question-templates/preview', allowed: stewards },
  { route: 'POST /v0/admin/question-templates', allowed: stewards },
  { route: 'GET /v0/stats', allowed: everyone },
  { route: 'GET /v0/predicates', allowed: everyone },
  { route: 'GET /v0/search', allowed: everyone, path: `/v0/search?q=${TEAM_WORD}` },
  { route: 'GET /v0/entities', allowed: everyone, path: `/v0/entities?ids=${person},${deal}` },
  { route: 'GET /v0/entities/:id', allowed: everyone, path: `/v0/entities/${person}` },
  { route: 'GET /v0/entities/:id/edges', allowed: everyone, path: `/v0/entities/${person}/edges` },
  { route: 'GET /v0/entities/:id/timeline', allowed: everyone, path: `/v0/entities/${person}/timeline` },
  { route: 'GET /v0/entities/:id/wiki', allowed: everyone, path: `/v0/entities/${person}/wiki` },
  { route: 'POST /v0/entities/:id/wiki', allowed: [...team, 'admin'], path: `/v0/entities/${person}/wiki` },
  { route: 'POST /v0/resolve', allowed: everyone, body: { kind: 'person', name: TEAM_WORD } },
  { route: 'POST /v0/graph', allowed: everyone, body: { op: 'similar', from: person } },
  { route: 'POST /v0/evidence', allowed: everyone, body: { subject: person, predicate: 'name' } },
  { route: 'GET /v0/views', allowed: everyone },
  { route: 'GET /v0/views/:id', allowed: everyone },
  { route: 'POST /v0/views', allowed: signedIn },
  { route: 'PUT /v0/views/:id', allowed: signedIn },
  { route: 'POST /v0/views/:id/undo', allowed: signedIn },
  { route: 'DELETE /v0/views/:id', allowed: signedIn },
  { route: 'POST /v0/views/run', allowed: everyone, body: { block: { show: 'table', query: { find: 'company', where: [{ name: TEAM_WORD }] } } } },
  { route: 'POST /v0/query', allowed: everyone, body: { find: 'company', where: [{ name: TEAM_WORD }] } },
  { route: 'POST /v0/match', allowed: everyone, body: { entries: [{ kind: 'company', name: TEAM_WORD }] } },
  { route: 'GET /v0/changes', allowed: everyone },
  // A stream that opens does not end by itself: a bad cursor tells who got as far as being read.
  { route: 'GET /v0/live', allowed: everyone, path: '/v0/live?after=x' },
  { route: 'GET /v0/copy', allowed: everyone },
  { route: 'POST /v0/copy', allowed: everyone, body: { ids: [person] } },
  { route: 'GET /v0/upstreams', allowed: everyone },
  { route: 'POST /v0/upstreams', allowed: owners },
  { route: 'DELETE /v0/upstreams/:id', allowed: owners },
  { route: 'PUT /v0/upstreams/:id/key', allowed: owners },
  { route: 'GET /v0/upstreams/:id/offers', allowed: leads, path: '/v0/upstreams/x/offers?entity=x' },
  { route: 'POST /v0/upstreams/:id/send', allowed: leads },
  { route: 'GET /v0/upstreams/:id/sent', allowed: team },
  { route: 'POST /v0/upstreams/:id/sent/:n/withdraw', allowed: leads, path: '/v0/upstreams/x/sent/0/withdraw' },
  { route: 'GET /v0/workers', allowed: everyone },
  { route: 'GET /v0/workers/:id', allowed: everyone, path: '/v0/workers/people-external-000000' },
  { route: 'GET /v0/stats/timeseries', allowed: everyone, path: '/v0/stats/timeseries?by=layer' },
  { route: 'GET /v0/entities/:id/history', allowed: everyone, path: `/v0/entities/${person}/history` },
  { route: 'GET /v0/edits', allowed: everyone },
  { route: 'POST /v0/edits', allowed: signedIn },
  { route: 'POST /v0/edits/:id/undo', allowed: signedIn, path: '/v0/edits/none/undo' },
  { route: 'POST /v0/imports/preview', allowed: team },
  { route: 'POST /v0/imports/:id/rows', allowed: team, path: '/v0/imports/import-0000000000000000/rows' },
  { route: 'POST /v0/entities/:id/duplicate', allowed: signedIn, path: `/v0/entities/${person}/duplicate` },
  { route: 'GET /v0/suggestions', allowed: [...signedIn, 'admin'] },
  { route: 'GET /v0/suggestions/:id', allowed: [...signedIn, 'admin'], path: '/v0/suggestions/0' },
  { route: 'POST /v0/suggestions/:id/accept', allowed: stewards, path: '/v0/suggestions/0/accept' },
  { route: 'POST /v0/suggestions/:id/decline', allowed: stewards, path: '/v0/suggestions/0/decline' },
  { route: 'POST /v0/suggestions/:id/withdraw', allowed: signedIn, path: '/v0/suggestions/0/withdraw' },
  { route: 'POST /v0/entities/:id/removal-request', allowed: signedIn, path: `/v0/entities/${person}/removal-request` },
  { route: 'GET /v0/removals', allowed: stewards },
  { route: 'POST /v0/removals/:id/dismiss', allowed: stewards, path: '/v0/removals/0/dismiss' },
  { route: 'POST /v0/entities/:id/remove', allowed: owners, path: `/v0/entities/${person}/remove` },
  { route: 'POST /v0/removals/:id/lift', allowed: owners, path: '/v0/removals/0/lift' },
  { route: 'POST /v0/removals/:id/keep-out', allowed: owners, path: '/v0/removals/0/keep-out' },
  { route: 'GET /v0/team', allowed: team },
  { route: 'POST /v0/shared-list', allowed: everyone },
  { route: 'POST /v0/me/list-share', allowed: signedIn },
  { route: 'POST /v0/me/claims', allowed: signedIn },
  { route: 'POST /v0/me/forget', allowed: signedIn },
  { route: 'POST /v0/vocabulary', allowed: signedIn },
  { route: 'POST /v0/sync', allowed: signedIn },
  { route: 'GET /v0/me/apps', allowed: signedIn },
  { route: 'POST /v0/me/apps', allowed: signedIn },
  { route: 'DELETE /v0/me/apps/:id', allowed: signedIn },
  { route: 'GET /v0/review', allowed: stewards },
  { route: 'POST /v0/admin/merge', allowed: stewards },
  { route: 'POST /v0/admin/split', allowed: stewards },
  { route: 'POST /v0/admin/held/:id', allowed: stewards, path: '/v0/admin/held/0' },
  { route: 'POST /internal/held/:id/written', allowed: ['ingest'], path: '/internal/held/0/written' },
  { route: 'POST /v0/admin/review/:id/dismiss', allowed: stewards, path: '/v0/admin/review/0/dismiss' },
  { route: 'POST /v0/admin/predicates', allowed: stewards },
  { route: 'POST /v0/admin/kinds', allowed: stewards },
  { route: 'POST /v0/admin/workers', allowed: stewards },
  { route: 'POST /v0/admin/workers/:id/token', allowed: stewards, path: '/v0/admin/workers/none/token' },
  { route: 'PATCH /v0/admin/workers/:id', allowed: stewards, path: '/v0/admin/workers/none' },
  { route: 'GET /v0/me', allowed: signedIn },
  { route: 'PATCH /v0/me', allowed: signedIn },
  { route: 'POST /v0/me/sign-in-link', allowed: signedIn },
  { route: 'GET /v0/me/assistants', allowed: signedIn },
  { route: 'POST /v0/me/assistants', allowed: signedIn },
  { route: 'DELETE /v0/me/assistants/:id', allowed: signedIn },
  // An assistant has a key of its own; nobody else's token opens this.
  { route: 'GET /mcp', allowed: everyone },
  { route: 'DELETE /mcp', allowed: everyone },
  { route: 'POST /mcp', allowed: ['visitor', 'seeing'] },
  { route: 'GET /mcp/me', allowed: everyone },
  { route: 'DELETE /mcp/me', allowed: everyone },
  { route: 'POST /mcp/me', allowed: [] },
  { route: 'GET /.well-known/oauth-protected-resource', allowed: everyone },
  { route: 'GET /.well-known/oauth-protected-resource/mcp', allowed: everyone },
  { route: 'GET /.well-known/oauth-protected-resource/mcp/me', allowed: everyone },
  { route: 'GET /.well-known/oauth-authorization-server', allowed: everyone },
  { route: 'POST /v0/assistant-requests', allowed: signedIn },
  { route: 'POST /v0/assistant-requests/approve', allowed: signedIn },
  { route: 'POST /v0/auth/assistant', allowed: everyone },
  { route: 'POST /v0/auth/start', allowed: everyone },
  { route: 'POST /v0/auth/token', allowed: everyone },
  { route: 'POST /v0/auth/invite', allowed: everyone },
  { route: 'POST /v0/auth/join', allowed: everyone },
  { route: 'POST /v0/auth/sign-out', allowed: signedIn },
  { route: 'POST /v0/setup', allowed: everyone },
  { route: 'GET /auth/go', allowed: everyone },
  { route: 'POST /auth/go', allowed: everyone },
  { route: 'GET /auth/callback', allowed: everyone },
  { route: 'GET /v0/admin/invites', allowed: owners },
  { route: 'POST /v0/admin/invites', allowed: owners },
  { route: 'POST /v0/admin/invites/:id/cancel', allowed: owners, path: '/v0/admin/invites/none/cancel' },
  { route: 'POST /v0/admin/users/:id/sign-in-link', allowed: owners, path: '/v0/admin/users/NONE/sign-in-link' },
  { route: 'GET /v0/settings', allowed: owners },
  { route: 'PATCH /v0/settings', allowed: owners },
  { route: 'GET /v0/admin/health', allowed: owners },
  { route: 'POST /v0/admin/health/test', allowed: owners },
  { route: 'POST /v0/admin/template', allowed: owners },
  { route: 'DELETE /v0/admin/sample', allowed: owners },
  { route: 'GET /v0/admin/users', allowed: owners },
  { route: 'GET /v0/admin/users.csv', allowed: owners },
  { route: 'GET /v0/admin/log', allowed: owners },
  { route: 'GET /v0/admin/log.csv', allowed: owners },
  { route: 'POST /v0/admin/users', allowed: owners },
  { route: 'PATCH /v0/admin/users/:id', allowed: owners, path: '/v0/admin/users/none' },
  { route: 'POST /v0/admin/users/:id/token', allowed: owners, path: '/v0/admin/users/NONE/token' },
  { route: 'DELETE /v0/admin/users/:id/token', allowed: owners, path: '/v0/admin/users/NONE/token' },
  { route: 'GET /v0/me/monitors', allowed: signedIn, own: true },
  { route: 'POST /v0/me/monitors', allowed: signedIn, own: true },
  { route: 'GET /v0/me/monitors/:id', allowed: signedIn, own: true },
  { route: 'PATCH /v0/me/monitors/:id', allowed: signedIn, own: true },
  { route: 'DELETE /v0/me/monitors/:id', allowed: signedIn, own: true },
  { route: 'GET /v0/me/monitors/:id/events', allowed: signedIn, own: true },
  { route: 'POST /v0/me/monitors/:id/read', allowed: signedIn, own: true },
  { route: 'GET /v0/me/proposals', allowed: signedIn, own: true },
  // An assistant alone proposes and takes back, from inside /mcp.
  { route: 'POST /v0/me/proposals', allowed: [] },
  { route: 'POST /v0/me/proposals/:id/withdraw', allowed: [] },
  { route: 'GET /v0/me/proposals/:id', allowed: signedIn, own: true },
  { route: 'POST /v0/me/proposals/:id/approve', allowed: signedIn, own: true },
  { route: 'POST /v0/me/proposals/:id/decline', allowed: signedIn, own: true },
  { route: 'GET /v0/connections', allowed: signedIn, own: true },
  { route: 'POST /v0/connections', allowed: team, own: true },
  { route: 'PATCH /v0/connections/:id', allowed: team, own: true },
  { route: 'DELETE /v0/connections/:id', allowed: signedIn, own: true },
  { route: 'POST /v0/connections/:id/sync', allowed: team, own: true },
  { route: 'GET /v0/connections/:id/people', allowed: team, own: true },
  { route: 'POST /v0/connections/:id/people', allowed: team, own: true },
  { route: 'GET /v0/crm/:space', allowed: team },
  { route: 'PATCH /v0/crm/:space', allowed: leads },
  { route: 'POST /v0/crm/:space/templates', allowed: leads },
  { route: 'POST /v0/crm/:space/fields', allowed: leads },
  { route: 'PATCH /v0/crm/:space/fields/:id', allowed: leads },
  { route: 'DELETE /v0/crm/:space/fields/:id', allowed: leads },
  { route: 'POST /v0/crm/:space/pipelines', allowed: leads },
  { route: 'POST /v0/crm/:space/shortlists', allowed: leads },
  { route: 'PATCH /v0/crm/:space/pipelines/:id', allowed: leads },
  { route: 'DELETE /v0/crm/:space/pipelines/:id', allowed: leads },
  { route: 'GET /v0/crm/:space/pipelines/:id/cards', allowed: team },
  { route: 'POST /v0/crm/:space/pipelines/:id/cards', allowed: team },
  { route: 'POST /v0/crm/:space/pipelines/:id/cards/many', allowed: team },
  { route: 'PATCH /v0/crm/:space/cards', allowed: team },
  { route: 'POST /v0/crm/:space/cards/remove', allowed: team },
  { route: 'POST /v0/crm/:space/cards/restore', allowed: team },
  { route: 'POST /v0/crm/:space/edits', allowed: team },
  { route: 'POST /v0/crm/:space/match', allowed: team, body: { entries: [{ kind: 'company', name: TEAM_WORD }] } },
  { route: 'POST /v0/crm/:space/entries', allowed: team },
  { route: 'POST /v0/crm/:space/entries/remove', allowed: team },
  { route: 'GET /v0/crm/:space/entries/:id', allowed: team },
  { route: 'PATCH /v0/crm/:space/entries/:id', allowed: team },
  { route: 'PUT /v0/crm/:space/entries/:id/tie', allowed: team },
  { route: 'GET /v0/crm/:space/notes', allowed: team },
  { route: 'POST /v0/crm/:space/notes', allowed: team },
  { route: 'PATCH /v0/crm/:space/notes/:id', allowed: team },
  { route: 'DELETE /v0/crm/:space/notes/:id', allowed: team },
  { route: 'GET /v0/crm/:space/tasks', allowed: team },
  { route: 'POST /v0/crm/:space/tasks', allowed: team },
  { route: 'PATCH /v0/crm/:space/tasks/:id', allowed: team },
  { route: 'DELETE /v0/crm/:space/tasks/:id', allowed: team },
  { route: 'GET /v0/crm/:space/activity', allowed: team },
  { route: 'GET /v0/crm/:space/imports', allowed: team },
  { route: 'POST /v0/crm/:space/imports', allowed: team },
  { route: 'POST /v0/crm/:space/imports/preview', allowed: team },
  { route: 'POST /v0/crm/:space/imports/:id/rows', allowed: team },
  { route: 'POST /v0/crm/:space/imports/:id/finish', allowed: team },
  { route: 'POST /v0/crm/:space/imports/:id/undo', allowed: team },
  { route: 'GET /v0/crm/:space/export.csv', allowed: team, path: '/v0/crm/team/export.csv?kind=person' },
  { route: 'GET /v0/crm/:space/export.json', allowed: team },
  { route: 'POST /internal/claims', allowed: ['ingest', 'bot'] },
  { route: 'POST /internal/runs', allowed: ['ingest', 'bot'] },
  { route: 'PATCH /internal/runs/:id', allowed: ['ingest', 'bot'], path: '/internal/runs/0' },
  { route: 'POST /internal/workers', allowed: ['ingest'] },
];
/** What a visitor may still ask of a members-only graph. */
const OPEN = [
  'GET /health',
  'GET /v0/server',
  'GET /v0/server/proof',
  'POST /v0/setup',
  ...ROUTES.map((w) => w.route).filter((r) => /^\w+ (\/v0)?\/auth\/(?!sign-out)|\/\.well-known\//.test(r)),
];

/** A real id for each CRM route that reads by id. */
const crmIds: Record<string, string> = {};

function call(app: typeof t, w: Walk, caller: Caller, space = 'team') {
  const [method, path] = w.route.split(' ') as [string, string];
  const url = (w.path ?? path).replace(':space', space).replace(':id', (method === 'GET' && crmIds[path.split('/')[4] ?? '']) || 'a'.repeat(16));
  if (method === 'GET') return app.get(url, headers[caller]);
  if (method === 'DELETE') return app.del(url, headers[caller]);
  return { PATCH: app.patch, PUT: app.put, POST: app.post }[method]!(url, w.body ?? { nonsense: true }, headers[caller]);
}

beforeAll(async () => {
  headers.admin = admin;
  headers.ingest = { authorization: `Bearer ${INGEST}` };
  for (const role of GRAPH_ROLES) {
    const r = await t.post('/v0/admin/users', { id: `walk_${role}_${tag}`, role }, admin);
    headers[role] = { authorization: `Bearer ${r.body.token}` };
  }
  headers.seeing = { ...headers.owner, 'x-rebox-see': 'everyone' };
  headers.asTeam = { ...headers.owner, 'x-rebox-see': 'team' };
  const bot = await t.post('/v0/admin/workers', { name: 'walk', owner: 'us', source: 'walk', layers: ['public/walk'] }, admin);
  headers.bot = { authorization: `Bearer ${bot.body.token}` };

  const claim = (subject: unknown, predicate: string, value: unknown, more = {}) => ({ subject, predicate, value, source_ref: 'people', ...more });
  await t.write('public/test', [nameClaim(person, 'Walked Person')]);
  const teamWrite = await t.post(
    '/v0/me/claims',
    {
      layer: firm,
      claims: [
        claim({ mint: { id: deal, kind: 'company' } }, 'name', TEAM_WORD),
        claim({ id: person }, 'description', TEAM_WORD),
        claim({ id: person }, 'milestone', { title: TEAM_WORD, kind: 'news', url: 'https://x.example' }, { valid_from: '2024-01-01' }),
        claim({ id: person }, 'worked_at', { title: TEAM_WORD }, { object: { id: deal }, valid_from: '2020-01-01' }),
      ],
    },
    headers.editor,
  );
  expect(teamWrite.body).toEqual({ written: 4, minted: 1 });
  const own = await t.post('/v0/me/claims', { layer: `user/walk_owner_${tag}/notes`, claims: [claim({ id: person }, 'headline', OWN_WORD)] }, headers.owner);
  expect(own.body).toEqual({ written: 1, minted: 0 });

  for (const [space, word, who] of [['me', OWN_WORD, headers.owner], ['team', TEAM_WORD, headers.steward]] as const) {
    const at = `/v0/crm/${space}`;
    const field = await t.post(`${at}/fields`, { kind: 'person', name: `f ${word}`, type: 'text' }, who);
    const pipeline = await t.post(`${at}/pipelines`, { kind: 'person', name: `p ${word}` }, who);
    const done = [
      field,
      pipeline,
      await t.patch(`${at}/entries/${person}`, { values: { [field.body.id]: word } }, who),
      await t.post(`${at}/entries`, { kind: 'person', name: `e ${word}` }, who),
      await t.post(`${at}/pipelines/${pipeline.body.id}/cards`, { entity: person, title: word }, who),
      await t.post(`${at}/notes`, { type: 'call', body: word, entries: [person] }, who),
      await t.post(`${at}/tasks`, { title: word, entries: [person] }, who),
      await t.put(`${at}/entries/${person}/tie`, { strength: 2, context: word }, who),
      await t.post(`${at}/imports`, { kind: 'person', filename: word, mapping: [{ to: 'name' }] }, who),
    ];
    expect(done.filter((r) => r.status >= 300)).toEqual([]);
    crmIds.pipelines = pipeline.body.id;
  }
  crmIds.entries = person;
  for (const [space, word, who] of [['me', OWN_WORD, headers.owner], ['team', TEAM_WORD, headers.steward]] as const) {
    expect((await t.post('/v0/views', { space, name: word, blocks: [{ show: 'text', text: word }] }, who)).status).toBe(201);
  }
});

// The other suites share this database, and see what the team has.
afterAll(async () => {
  for (const { id, name } of (await t.get('/v0/views', headers.steward)).body.views) if (name === TEAM_WORD) await t.del(`/v0/views/${id}`, headers.steward);
});

describe('every route, every caller', () => {
  it('has a line in the walk', () => {
    const real = new Set(t.app.routes.filter((r) => r.method !== 'ALL' && r.path !== '*').map((r) => `${r.method} ${r.path}`));
    expect([...real].sort()).toEqual(ROUTES.map((w) => w.route).sort());
  });

  it.each(ROUTES.map((w) => [w.route, w] as const))('%s', async (_route, w) => {
    for (const caller of CALLERS) {
      const { status } = await call(t, w, caller);
      const refused = status === 401 || status === 403;
      expect([caller, refused ? status : 'allowed']).toEqual([caller, w.allowed.includes(caller === 'asTeam' ? 'owner' : caller) && !(w.own && caller === 'asTeam') ? 'allowed' : caller === 'visitor' || caller === 'seeing' ? 401 : 403]);
      expect(status).not.toBe(500);
    }
    expect([w.route, (await call(closed, w, 'visitor')).status === 401]).toEqual([w.route, !OPEN.includes(w.route)]);
    expect([w.route, (await call(closed, w, 'seeing')).status === 401]).toEqual([w.route, !w.allowed.includes('seeing')]);
  });

  it('nothing private reaches a caller outside it', async () => {
    const seen = { [TEAM_WORD]: new Set<Caller>(), [OWN_WORD]: new Set<Caller>(), [firm]: new Set<Caller>() };
    for (const w of ROUTES.filter((r) => r.route.startsWith('GET ') || ['POST /v0/query', 'POST /v0/views/run', 'POST /v0/match', 'POST /v0/crm/:space/match'].includes(r.route))) {
      for (const caller of CALLERS) {
        const text = JSON.stringify([(await call(t, w, caller)).body, (await call(t, w, caller, 'me')).body]);
        for (const word of Object.keys(seen)) if (text.includes(word)) seen[word]!.add(caller);
      }
    }
    expect([...seen[TEAM_WORD]!]).toEqual(['asTeam', ...team]);
    expect([...seen[firm]!]).toEqual(['asTeam', ...team]);
    expect([...seen[OWN_WORD]!]).toEqual(['owner']);
  });

  it('says on the card whose eyes it is, and refuses any others', async () => {
    const card = async (see: string) => (await t.get('/v0/server', { ...headers.owner, 'x-rebox-see': see })).body.you;
    expect(await card('team')).toMatchObject({ role: 'user', id: `walk_owner_${tag}`, graph_role: 'owner', seeing: 'team' });
    expect((await card('team')).local_ids).toBeUndefined();
    expect((await t.get('/v0/crm/me', headers.asTeam)).status).toBe(403);
    expect((await t.get('/v0/server', { ...headers.owner, 'x-rebox-see': 'noor' })).status).toBe(400);
  });
});
