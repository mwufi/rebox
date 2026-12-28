import { Hono } from 'hono';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AppEnv } from '../src/app.js';
import { createAudit } from '../src/audit.js';
import { forbidden, localIdPrefix } from '../src/auth.js';
import { loadConfig } from '../src/config.js';
import type { ApiError } from '../src/errors.js';
import { checkHealth, reportProblems } from '../src/health.js';
import { createTestDb, DB_NAME } from './global-setup.js';
import { ADMIN, INGEST, nameClaim, setupApp, testConfig, uid } from './helpers.js';

const SETUP = 'e'.repeat(32);
const urls = createTestDb(`${DB_NAME}_audit`);
const t = setupApp({ urls, env: 'prod', config: { setupToken: SETUP, trustProxy: true, watch: { backupMaxAgeHours: null, alertUrl: null, sources: [] } } });
const admin = { authorization: `Bearer ${ADMIN}` };
const from = (ip: string, more: Record<string, string> = {}) => ({ 'x-forwarded-for': ip, ...more });

interface Row {
  action: string;
  actor: string | null;
  target: string | null;
  address: string | null;
  detail: Record<string, any>;
}
const rows = () => t.owner<Row[]>`select action, actor, target, address, detail from security_log order by id`;
const last = async () => (await rows()).at(-1)!;
const codeOf = (link: string) => link.split('#')[1]!;

let owner: Record<string, string>;
beforeAll(async () => {
  const made = await t.post('/v0/setup', { token: SETUP, name: 'Olive' });
  owner = { authorization: `Bearer ${made.body.token}` };
  expect((await rows()).map((r) => [r.action, r.actor, r.detail.how])).toEqual([
    ['account.made', 'olive', 'setup'],
    ['sign_in', 'olive', 'setup'],
  ]);
  await t.post('/v0/admin/template', { id: 'people' }, owner);
});

/** Changes that are not in this log. Each has its own history, with who made it, or changes nothing that lasts. */
const ELSEWHERE = [
  /^POST \/v0\/(resolve|graph|evidence|shared-list|copy)$/,
  // They write nothing.
  /^POST \/v0\/(questions\/(fill|draft)|admin\/question-templates\/preview)$/,
  /^POST \/v0\/(query|match|edits|suggestions|imports|sync|me\/claims|me\/forget)/,
  /^POST \/v0\/entities\/:id\/(wiki|duplicate|removal-request)$/,
  /^POST \/v0\/admin\/(merge|split|held\/:id|review\/:id\/dismiss)$/,
  // Each row says what became of it.
  /^POST \/v0\/upstreams\/:id\/sent\/:n\/withdraw$/,
  /^PATCH \/v0\/me$/,
  /^(POST|DELETE) \/mcp/,
  // Only says who asks; the yes is logged.
  /^POST \/v0\/assistant-requests$/,
  /^(POST|PUT|PATCH) \/v0\/crm\//,
  // Each page says who changed it last; the team's keep a history of their claims.
  /^(POST|PUT|DELETE) \/v0\/views/,
  // Someone's own connection is nobody else's business.
  /^\w+ \/v0\/connections/,
  // What someone has the server watch for them, too.
  /^\w+ \/v0\/me\/monitors/,
  // What is approved is an edit, and the proposal keeps which of it was declined.
  /^\w+ \/v0\/me\/proposals/,
  /^\w+ \/internal\//,
  /^(GET|POST) \/auth\//,
  /^POST \/v0\/auth\/(start|invite)$/,
];

/** Everything else, done once for real: what it leaves in the log, and about whom. */
type Step = [route: string, action: string, run: () => Promise<{ status: number; body: any }>, target?: () => string];
const kept: Record<string, string> = {};
const person = uid('person', 'gone');
const STEPS: Step[] = [
  ['POST /v0/admin/users', 'account.made', () => t.post('/v0/admin/users', { id: 'ed', name: 'Ed', role: 'editor' }, owner), () => 'ed'],
  ['PATCH /v0/admin/users/:id', 'account.changed', () => t.patch('/v0/admin/users/ed', { role: 'steward' }, owner), () => 'ed'],
  ['POST /v0/admin/users/:id/token', 'account.token_made', () => t.post('/v0/admin/users/ed/token', {}, owner), () => 'ed'],
  ['DELETE /v0/admin/users/:id/token', 'account.token_ended', () => t.del('/v0/admin/users/ed/token', owner), () => 'ed'],
  ['POST /v0/me/list-share', 'list.shared', async () => {
    const entry = uid('person', 'share');
    await t.write('public/audit', [nameClaim(entry, 'In a list')]);
    const list = kept.list = `local:list:${localIdPrefix('olive')}audit`;
    await t.post('/v0/me/claims', { layer: 'user/olive/lists', claims: [
      { subject: { mint: { id: list, kind: 'list' } }, predicate: 'name', value: 'Private title', source_ref: list },
      { subject: { id: list }, predicate: 'includes', object: { id: entry }, value: null, source_ref: list },
    ] }, owner);
    const preview = await t.post('/v0/me/list-share', { list, action: 'preview' }, owner);
    const result = await t.post('/v0/me/list-share', { list, action: 'share', revision: preview.body.revision }, owner);
    expect((await last()).detail).toEqual({ count: 1, updated: false });
    expect(JSON.stringify(await rows())).not.toContain(result.body.token);
    return result;
  }],
  ['POST /v0/me/list-share', 'list.revoked', () => t.post('/v0/me/list-share', { list: kept.list, action: 'revoke' }, owner)],
  ['GET /v0/admin/users.csv', 'people.exported', () => t.get('/v0/admin/users.csv', owner)],
  ['POST /v0/admin/users/:id/sign-in-link', 'account.link_made', () => t.post('/v0/admin/users/ed/sign-in-link', {}, owner), () => 'ed'],
  ['POST /v0/me/sign-in-link', 'account.link_made', () => t.post('/v0/me/sign-in-link', {}, owner), () => 'olive'],
  ['POST /v0/me/assistants', 'assistant.connected', async () => {
    const r = await t.post('/v0/me/assistants', { name: 'Claude', sees: 'team' }, owner);
    kept.assistant = r.body.id;
    return r;
  }, () => kept.assistant!],
  ['DELETE /v0/me/assistants/:id', 'assistant.ended', () => t.del(`/v0/me/assistants/${kept.assistant}`, owner), () => kept.assistant!],
  ['POST /v0/me/apps', 'app.connected', async () => {
    const r = await t.post('/v0/me/apps', { name: 'Mac', source: 'sessions' }, owner);
    kept.app = r.body.id;
    return r;
  }, () => kept.app!],
  ['DELETE /v0/me/apps/:id', 'app.ended', () => t.del(`/v0/me/apps/${kept.app}`, owner), () => kept.app!],
  ['POST /v0/vocabulary', 'vocabulary.changed', () => t.post('/v0/vocabulary', { kinds: [{ id: 'gadget', one: 'Gadget', many: 'Gadgets' }] }, owner)],
  ['POST /v0/admin/invites', 'invite.made', async () => {
    const r = await t.post('/v0/admin/invites', { role: 'member' }, owner);
    kept.invite = r.body.id;
    return r;
  }, () => kept.invite!],
  ['POST /v0/admin/invites/:id/cancel', 'invite.cancelled', () => t.post(`/v0/admin/invites/${kept.invite}/cancel`, {}, owner), () => kept.invite!],
  ['PATCH /v0/settings', 'settings.changed', () => t.patch('/v0/settings', { access: 'private' }, owner)],
  ['POST /v0/admin/template', 'template.added', () => t.post('/v0/admin/template', { id: 'people', sample: true }, owner), () => 'people'],
  ['POST /v0/admin/question-templates', 'question_template.installed', async () => {
    const link = { op: 'similar', from: { input: 'who' }, predicates: ['worked_at'] };
    const template = { version: 1, id: 'colleagues', name: 'Colleagues', questions: [{ id: 'like', show: 'connections', title: 'Who is like them?', question: link, inputs: [{ id: 'who', type: 'entry', label: 'Person', kinds: ['person'] }] }] };
    const { basis } = (await t.post('/v0/admin/question-templates/preview', { template }, owner)).body;
    return t.post('/v0/admin/question-templates', { template, basis }, owner);
  }, () => 'colleagues'],
  ['DELETE /v0/admin/sample', 'sample.removed', () => t.del('/v0/admin/sample', owner)],
  ['POST /v0/admin/kinds', 'vocabulary.changed', () => t.post('/v0/admin/kinds', { id: 'fund', one: 'Fund', many: 'Funds' }, owner)],
  ['POST /v0/admin/predicates', 'vocabulary.changed', () => t.post('/v0/admin/predicates', { predicates: [{ id: 'nickname', subject_kinds: ['person'], object_kind: null, cardinality: 'one', meta: { label: 'Nickname' } }] }, owner)],
  ['POST /v0/admin/workers', 'bot.made', async () => {
    const r = await t.post('/v0/admin/workers', { name: 'auditbot', kind: 'external', source: 'audit', owner: 'us', layers: ['public/audit'] }, owner);
    kept.bot = r.body.id;
    return r;
  }, () => kept.bot!],
  ['PATCH /v0/admin/workers/:id', 'bot.changed', () => t.patch(`/v0/admin/workers/${kept.bot}`, { trust: 0.4, config: { password: 'hunter2' } }, owner), () => kept.bot!],
  ['POST /v0/admin/workers/:id/token', 'bot.token_made', () => t.post(`/v0/admin/workers/${kept.bot}/token`, {}, owner), () => kept.bot!],
  ['GET /v0/crm/:space/export.json', 'team.exported', () => t.get('/v0/crm/team/export.json', owner)],
  ['GET /v0/crm/:space/export.csv', 'team.exported', () => t.get('/v0/crm/team/export.csv?kind=person', owner)],
  ['DELETE /v0/crm/:space/fields/:id', 'team.deleted', async () => {
    kept.field = (await t.post('/v0/crm/team/fields', { kind: 'person', name: 'Audit', type: 'text' }, owner)).body.id;
    return t.del(`/v0/crm/team/fields/${kept.field}`, owner);
  }, () => kept.field!],
  ['DELETE /v0/crm/:space/pipelines/:id', 'team.deleted', async () => {
    kept.pipeline = (await t.post('/v0/crm/team/pipelines', { kind: 'person', name: 'Audit', stages: [{ name: 'One' }] }, owner)).body.id;
    return t.del(`/v0/crm/team/pipelines/${kept.pipeline}`, owner);
  }, () => kept.pipeline!],
  ['DELETE /v0/crm/:space/tasks/:id', 'team.deleted', async () => {
    kept.task = (await t.post('/v0/crm/team/tasks', { title: 'Call' }, owner)).body.id;
    return t.del(`/v0/crm/team/tasks/${kept.task}`, owner);
  }, () => kept.task!],
  ['DELETE /v0/crm/:space/notes/:id', 'team.deleted', async () => {
    await t.write('public/audit', [nameClaim(person, 'Gone Person')]);
    kept.note = (await t.post('/v0/crm/team/notes', { type: 'note', body: 'Hello', entries: [person] }, owner)).body.id;
    return t.del(`/v0/crm/team/notes/${kept.note}`, owner);
  }, () => kept.note!],
  ['POST /v0/removals/:id/dismiss', 'removal.dismissed', async () => {
    await t.post(`/v0/entities/${person}/removal-request`, { reason: 'please' }, owner);
    const [open] = await t.owner`select id::text as id from removal where status = 'open'`;
    kept.request = open!.id;
    return t.post(`/v0/removals/${kept.request}/dismiss`, {}, owner);
  }, () => kept.request!],
  ['POST /v0/entities/:id/remove', 'entry.removed', async () => {
    const r = await t.post(`/v0/entities/${person}/remove`, { reason: 'asked' }, owner);
    kept.removal = String(r.body.removal_id);
    return r;
  }, () => kept.removal!],
  ['POST /v0/removals/:id/lift', 'removal.lifted', () => t.post(`/v0/removals/${kept.removal}/lift`, {}, owner), () => kept.removal!],
  ['POST /v0/removals/:id/keep-out', 'removal.kept_out', async () => {
    const [held] = await t.owner`insert into removal (entity_id, kind, status) values (${uid('person')}, 'person', 'held') returning id::text as id`;
    kept.held = held!.id;
    return t.post(`/v0/removals/${kept.held}/keep-out`, {}, owner);
  }, () => kept.held!],
  ['GET /v0/admin/log.csv', 'log.exported', () => t.get('/v0/admin/log.csv', owner)],
  ['POST /v0/auth/sign-out', 'sign_out', () => t.post('/v0/auth/sign-out?others=true', {}, owner)],
];

describe('the security log', () => {
  it.each(STEPS)('%s leaves %s', async (_route, action, run, target) => {
    const before = (await rows()).length;
    const r = await run();
    expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
    const added = (await rows()).slice(before);
    expect(added.map((x) => [x.action, x.actor])).toEqual([[action, 'olive']]);
    if (target) expect(added[0]!.target).toBe(target());
  });

  it('covers every route that changes something, or says where else that is kept', () => {
    // Tested with a provider, a setup link or a second graph of their own: signin.test.ts, mcp-signin.test.ts, the start of this file, upstream.test.ts and upstream-send.test.ts.
    const others = ['POST /v0/assistant-requests/approve', 'POST /v0/auth/assistant', 'POST /v0/setup', 'POST /v0/auth/token', 'POST /v0/auth/join', 'POST /v0/admin/health/test', 'POST /v0/upstreams', 'DELETE /v0/upstreams/:id', 'PUT /v0/upstreams/:id/key', 'POST /v0/upstreams/:id/send'];
    const real = t.app.routes.filter((r) => r.path !== '*' && !['ALL', 'GET'].includes(r.method)).map((r) => `${r.method} ${r.path}`);
    const known = new Set([...STEPS.map(([route]) => route), ...others]);
    expect([...new Set(real)].filter((r) => !known.has(r) && !ELSEWHERE.some((e) => e.test(r)))).toEqual([]);
  });

  it('says what a change was and became, and keeps passwords out', async () => {
    const all = await rows();
    const of = (action: string) => all.find((r) => r.action === action)!.detail;
    expect(of('account.changed')).toEqual({ role: ['editor', 'steward'] });
    expect(of('settings.changed')).toEqual({ access: ['public', 'private'] });
    expect(of('bot.changed')).toMatchObject({ config: ['password'] });
    const text = JSON.stringify(all);
    for (const secret of ['hunter2', SETUP, 'Gone Person', person]) expect(text).not.toContain(secret);
    expect(text).not.toMatch(/rbx[uw]_/);
  });

  it('a change that fails leaves nothing', async () => {
    const before = (await rows()).length;
    expect((await t.patch('/v0/admin/users/olive', { role: 'member' }, owner)).status).toBe(409);
    expect((await t.patch('/v0/admin/users/ed', { role: 'steward' }, owner)).status).toBe(200);
    expect((await rows()).length).toBe(before);
  });

  it('what someone does in their own space is not in it', async () => {
    const before = (await rows()).length;
    const field = (await t.post('/v0/crm/me/fields', { kind: 'person', name: 'Mine', type: 'text' }, owner)).body.id;
    expect((await t.del(`/v0/crm/me/fields/${field}`, owner)).status).toBe(200);
    expect((await t.get('/v0/crm/me/export.json', owner)).status).toBe(200);
    expect((await rows()).length).toBe(before);
  });

  it('the shared admin token shows as admin, with the address it was used from', async () => {
    await t.patch('/v0/admin/users/ed', { name: 'Eddie' }, from('203.0.113.4', admin));
    expect(await last()).toMatchObject({ action: 'account.changed', actor: 'admin', address: '203.0.113.4', detail: { name: ['Ed', 'Eddie'] } });
  });

  it('a person who joins with a link, and then loses access', async () => {
    const { link } = (await t.post('/v0/admin/invites', { role: 'editor' }, owner)).body;
    const joined = await t.post('/v0/auth/join', { code: codeOf(link), name: 'Ina' }, from('198.51.100.9'));
    expect((await rows()).slice(-2)).toMatchObject([
      { action: 'account.made', actor: 'ina', target: 'ina', detail: { role: 'editor', how: 'link' } },
      { action: 'sign_in', actor: 'ina', address: '198.51.100.9', detail: { how: 'link' } },
    ]);
    const ina = { authorization: `Bearer ${joined.body.token}` };
    expect((await t.get('/v0/admin/users', ina)).status).toBe(403);
    expect(await last()).toMatchObject({ action: 'access.refused', actor: 'ina', detail: { reason: 'forbidden', route: 'GET /v0/admin/users' } });
    await t.patch('/v0/admin/users/ina', { status: 'revoked' }, owner);
    expect((await t.get('/v0/me', { ...ina, ...from('198.51.100.9') })).status).toBe(401);
    expect(await last()).toMatchObject({ action: 'token.refused', actor: null, address: '198.51.100.9', detail: { route: 'GET /v0/me' } });
  });

  it('sign-ins that were refused, but not a request that was only mistyped', async () => {
    await t.post('/v0/auth/join', { code: 'a'.repeat(32) }, from('198.51.100.30'));
    expect(await last()).toMatchObject({ action: 'sign_in.refused', address: '198.51.100.30', detail: { reason: 'invalid_invite', route: 'POST /v0/auth/join' } });
    await t.post('/v0/setup', { token: 'b'.repeat(32), name: 'Eve' }, from('198.51.100.31'));
    expect(await last()).toMatchObject({ action: 'sign_in.refused', address: '198.51.100.31', detail: { reason: 'forbidden' } });
    const before = (await rows()).length;
    await t.post('/v0/auth/join', { code: 'nope' }, from('198.51.100.32'));
    await t.get('/v0/search?q=x', from('198.51.100.32'));
    expect((await rows()).length).toBe(before);
  });

  it('many refusals in a row become two rows: the first, and how many followed', async () => {
    const audit = createAudit(t.db, testConfig(), () => {}, 150);
    const app = new Hono<AppEnv>().get('/v0/admin/users', () => {
      throw forbidden();
    });
    app.onError(async (err, c) => {
      await audit.refused(c, err as ApiError);
      return c.json({}, 403);
    });
    const before = (await rows()).length;
    for (let i = 0; i < 40; i++) await app.request('/v0/admin/users');
    await expect.poll(async () => (await rows()).slice(before).map((r) => [r.action, r.detail.times])).toEqual([
      ['access.refused', undefined],
      ['access.refused', 39],
    ]);
  });

  it('nobody can change or delete an event through the server', async () => {
    const app = t.db.sql;
    for (const sql of ['update security_log set actor = null', 'delete from security_log', 'truncate security_log']) {
      await expect(app.unsafe(sql)).rejects.toThrow(/permission denied/);
    }
  });

  it('goes to the log on standard output too, and every request there says who and from where', async () => {
    await t.patch('/v0/admin/users/ed', { name: 'Edward' }, from('203.0.113.5', owner));
    expect(t.logs.slice(-2)).toMatchObject([
      { msg: 'security', action: 'account.changed', actor: 'olive', target: 'ed', address: '203.0.113.5' },
      { method: 'PATCH', status: 200, actor: 'olive', address: '203.0.113.5' },
    ]);
    await t.post('/internal/workers', { name: 'x', kind: 'connector', source: 'x', layers: ['public/x'] }, { authorization: `Bearer ${INGEST}` });
    expect(t.logs.at(-1)).toMatchObject({ actor: 'ingest' });
  });
});

describe('reading it', () => {
  it('a page at a time, newest first, with names', async () => {
    const first = await t.get('/v0/admin/log?limit=5', owner);
    expect(first.body.events).toHaveLength(5);
    const second = await t.get(`/v0/admin/log?limit=5&before=${first.body.next}`, owner);
    const ids = [...first.body.events, ...second.body.events].map((e: { id: number }) => e.id);
    expect(ids).toEqual([...ids].sort((a, b) => b - a));
    expect(new Set(ids).size).toBe(10);
    const changed = await t.get('/v0/admin/log?action=account.changed&actor=olive', owner);
    expect(changed.body.events[0]).toMatchObject({ actor: { id: 'olive', name: 'Olive' }, target: { id: 'ed', name: 'Edward' } });
    expect(changed.body.events.every((e: { action: string }) => e.action === 'account.changed')).toBe(true);
    const two = await t.get('/v0/admin/log?limit=200&action=sign_in,sign_out', owner);
    expect(new Set(two.body.events.map((e: { action: string }) => e.action))).toEqual(new Set(['sign_in', 'sign_out']));
    expect((await t.get('/v0/admin/log?until=2020-01-01', owner)).body).toEqual({ events: [], next: null });
    expect((await t.get('/v0/admin/log?action=nope', owner)).status).toBe(400);
  });

  it('as a file, oldest first', async () => {
    const r = await t.get('/v0/admin/log.csv', owner);
    expect(r.headers.get('content-disposition')).toContain('security-log.csv');
    const lines = r.body.trim().split('\r\n');
    expect(lines[0]).toContain('Number,Time (UTC),Action,Who');
    expect(lines[1]).toContain(',account.made,olive,Olive,olive,');
    expect(lines).toHaveLength((await rows()).length + 1);
  });
});

describe('looking after it', () => {
  beforeEach(() => t.owner`truncate problem`);

  it('many refusals in an hour are a problem that is told to the operator', async () => {
    const config = testConfig({ watch: { backupMaxAgeHours: null, alertUrl: null, sources: [] } });
    const found = async () => (await checkHealth(t.db, config)).problems.find((p) => p.id === 'refused')?.message;
    await t.owner`delete from security_log where action like '%.refused'`;
    await t.owner`insert into security_log (action, address, detail) values ('token.refused', '192.0.2.8', '{"times": 48}')`;
    expect(await found()).toBeUndefined();
    await t.owner`insert into security_log (action, address) values ('token.refused', '192.0.2.8'), ('sign_in.refused', '192.0.2.9')`;
    expect(await found()).toBe('50 sign-ins or requests were refused in the last hour, 49 of them from 192.0.2.8. See the security log');
    const told: unknown[] = [];
    await reportProblems(t.db, config, 'Reading room', (l) => told.push(l));
    expect(told).toContainEqual(expect.objectContaining({ problem: 'refused' }));
  });

  it('is kept 400 days unless set, and never less than 90', async () => {
    const env = { DATABASE_URL: 'postgres://a:b@db/rebox' };
    expect(loadConfig(env).logDays).toBe(400);
    expect(() => loadConfig({ ...env, REBOX_LOG_DAYS: '30' })).toThrow(/90 to 3650/);
    await t.owner`insert into security_log (action, at) values ('sign_in', now() - interval '100 days'), ('sign_in', now() - interval '60 days')`;
    const prune = async (days: number) => Number((await t.db.sql`select prune_security_log(${days}) as n`)[0]!.n);
    expect(await prune(400)).toBe(0);
    expect(await prune(1)).toBe(1);
  });
});
