import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { WatchConfig } from '../src/config.js';
import { checkHealth, reportProblems, type Health } from '../src/health.js';
import { createTestDb, DB_NAME } from './global-setup.js';
import { ADMIN, setupApp, testConfig } from './helpers.js';

const urls = createTestDb(`${DB_NAME}_health`);
const watch: WatchConfig = { backupMaxAgeHours: 26, alertUrl: null, sources: ['hn', 'exa'] };
const t = setupApp({ urls, config: { watch } });
const admin = { authorization: `Bearer ${ADMIN}` };
const config = (more: Partial<WatchConfig> = {}) => testConfig({ watch: { ...watch, ...more } });
/** The disk of the machine running the tests is not what they are about. */
const problems = async (c = config()) => (await checkHealth(t.db, c)).problems.filter((p) => p.id !== 'disk');

const backup = (hoursAgo: number, ok = true, error: string | null = null) =>
  t.owner`insert into backup_run (at, ok, file, bytes, error) values (now() - make_interval(hours => ${hoursAgo}), ${ok}, 'rebox-x.tar', 10, ${error})`;
const job = (source: string, status: string, hoursAgo: number, attempts = 3, error: string | null = null) =>
  t.owner`
    insert into job (kind, payload, status, attempts, last_error, run_after, finished_at)
    values ('sync', ${t.owner.json({ source })}, ${status}, ${attempts}, ${error}, now() - make_interval(hours => ${hoursAgo}),
            ${status === 'queued' ? null : t.owner`now() - make_interval(hours => ${hoursAgo})`})`;

beforeEach(async () => {
  await t.owner`truncate backup_run, job, problem`;
  await t.get('/v0/server');
  await t.owner`update server_identity set created_at = now() - interval '3 days'`;
});

describe('what counts as a problem', () => {
  it('a backup that failed, is late or never happened', async () => {
    expect(await problems()).toEqual([{ id: 'backup', message: 'There is no backup yet' }]);
    await backup(30);
    expect(await problems()).toEqual([{ id: 'backup', message: 'No backup for 30 hours' }]);
    await backup(1);
    expect(await problems()).toEqual([]);
    await backup(0, false, 'pg_dump: starting\npg_dump: error: no space left on device');
    expect(await problems()).toEqual([{ id: 'backup', message: 'The last backup failed: pg_dump: error: no space left on device' }]);
  });

  it('not on a server that is too new for a backup, or that makes none', async () => {
    await t.owner`update server_identity set created_at = now()`;
    expect(await problems()).toEqual([]);
    await t.owner`update server_identity set created_at = now() - interval '9 days'`;
    expect(await problems(config({ backupMaxAgeHours: null }))).toEqual([]);
  });

  it('a bot that gave up, until its next run works', async () => {
    await backup(1);
    await job('hn', 'failed', 3, 3, 'Traceback\nHTTPError: 500');
    await job('wikidata', 'failed', 3);
    expect(await problems()).toEqual([{ id: 'bot:hn', message: 'The hn bot keeps failing: HTTPError: 500' }]);
    await job('hn', 'done', 1);
    expect(await problems()).toEqual([]);
  });

  it('bots that no longer pick up work, only while they are on', async () => {
    await backup(1);
    await job('hn', 'queued', 7, 0);
    expect((await problems()).map((p) => p.id)).toEqual(['bots']);
    expect(await problems(config({ sources: [] }))).toEqual([]);
    await job('exa', 'done', 1);
    expect(await problems()).toEqual([]);
  });
});

describe('alerts', () => {
  let hook: Server;
  let url: string;
  let answer = 200;
  const got: string[] = [];
  beforeAll(async () => {
    hook = createServer((req, res) => {
      let body = '';
      req.on('data', (d) => (body += d));
      req.on('end', () => {
        if (answer === 200) got.push(JSON.parse(body).text);
        res.writeHead(answer).end();
      });
    });
    await new Promise<void>((done) => hook.listen(0, '127.0.0.1', done));
    url = `http://127.0.0.1:${(hook.address() as AddressInfo).port}/`;
  });
  afterAll(() => void hook.close());
  beforeEach(() => {
    got.length = 0;
    answer = 200;
  });

  const health = (...problems: Health['problems']): Health => ({ ok: false, version: 'x', problems, last_backup: null, disk: null, alerts: true });
  const report = (h: Health) => reportProblems(t.db, config({ alertUrl: url }), 'Novels', () => {}, h);
  const late = { id: 'backup', message: 'No backup for 30 hours' };

  it('go out once when a problem starts and once when it is over', async () => {
    await report(health(late));
    await report(health({ ...late, message: 'No backup for 31 hours' }));
    expect(got).toEqual(['Novels (https://graph.test)\nNo backup for 30 hours']);
    await report(health());
    await report(health());
    expect(got.slice(1)).toEqual(['Novels (https://graph.test)\nFixed: No backup for 30 hours']);
  });

  it('are tried again when the first attempt does not arrive', async () => {
    answer = 500;
    await expect(report(health(late))).rejects.toThrow('answered 500');
    answer = 200;
    await report(health(late));
    expect(got).toHaveLength(1);
  });

  it('can be tested, and say when no address is set', async () => {
    expect((await t.post('/v0/admin/health/test', {}, admin)).body.message).toBe('REBOX_ALERT_URL is not set');
    const on = setupApp({ urls, config: { watch: { ...watch, alertUrl: url } } });
    expect((await on.post('/v0/admin/health/test', {}, admin)).body).toEqual({ sent: true });
    expect(got[0]).toContain('This is a test');
    answer = 404;
    expect((await on.post('/v0/admin/health/test', {}, admin)).status).toBe(409);
    expect(JSON.stringify((await on.get('/v0/admin/health', admin)).body)).not.toContain(url);
  });
});
