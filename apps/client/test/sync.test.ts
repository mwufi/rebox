import { execFileSync } from 'node:child_process';
import { appendFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { Api, serverUrl } from '../src/api.js';
import { loadConfig, saveConfig, type Audience } from '../src/config.js';
import { lock } from '../src/files.js';
import { Logs } from '../src/logs.js';
import { loop, open, planOf } from '../src/run.js';
import { Mirror } from '../src/sync.js';
import { fakeServer, jsonl, machine, rows, uuid } from './helpers.js';

let m: ReturnType<typeof machine>;
let server: Awaited<ReturnType<typeof fakeServer>>;
beforeEach(async () => {
  m = machine();
  server = await fakeServer();
  saveConfig({ ...loadConfig(), server: server.url, key: 'rbxc_a_x' });
});
afterEach(() => server.close());

const share = (rules: Record<string, Audience>, byDefault: Audience = 'me') => saveConfig({ ...loadConfig(), share: { default: byDefault, rules } });
async function sync() {
  const config = loadConfig();
  const logs = new Logs();
  await logs.scan(config);
  const entries = planOf(config, logs);
  logs.save();
  const { mirror } = await open(config);
  return mirror.bring(entries);
}
const session = (n: number) => `session claude-code:${uuid(n)}`;
const ids = (space: 'me' | 'team') => [...server.spaces[space].keys()].sort();

test('sends sessions with their projects, repos and pull requests, once', async () => {
  const app = m.repo('app', 'git@github.com:o/app.git');
  const lib = m.repo('lib', 'https://github.com/o/lib');
  const r = rows(uuid(1), join(app, 'src'));
  m.claude(uuid(1), [r.prompt('x'), r.title('Fix it'), r.edit(join(app, 'src/a.ts')), r.edit(join(lib, 'b.ts')), r.edit(join(m.dir, 'claude/plans/p.md')), r.pr('https://github.com/o/app/pull/3')]);
  expect((await sync()).sent).toBe(6);
  expect(ids('me')).toEqual(['project github.com/o/app', 'project github.com/o/lib', 'pullrequest github.com/o/app/pull/3', 'repo github.com/o/app', 'repo github.com/o/lib', session(1)]);
  const s = server.spaces.me.get(session(1))!;
  expect(s.fields).toMatchObject({ name: 'Fix it', session_agent: 'Claude Code', session_files: ['src/a.ts', 'lib/b.ts'], session_started_at: '2026-12-26T01:00:00Z' });
  expect(s.links.worked_on!.map((l) => l.key)).toEqual(['github.com/o/app', 'github.com/o/lib']);
  expect(server.spaces.me.get('project github.com/o/app')!.fields).toMatchObject({ name: 'app', project_folder: app });

  const before = server.syncs().length;
  expect(await sync()).toMatchObject({ sent: 0, removed: 0 });
  expect(server.syncs()).toHaveLength(before);
});

test('a worktree is its repository, also after it is deleted', async () => {
  const app = m.repo('app', 'git@github.com:o/app.git');
  execFileSync('git', ['-C', app, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'x']);
  const tree = join(m.dir, 'trees/feature');
  execFileSync('git', ['-C', app, 'worktree', 'add', '-q', tree]);
  const r = rows(uuid(1), tree);
  const log = m.claude(uuid(1), [r.prompt('x'), r.edit(join(tree, 'a.ts'))]);
  await sync();
  rmSync(tree, { recursive: true });
  appendFileSync(log, jsonl([r.edit(join(tree, 'deep/b.ts'))]));
  await sync();
  expect(ids('me')).toContain('project github.com/o/app');
  expect(server.spaces.me.get(session(1))!.fields.session_files).toEqual(['a.ts', 'deep/b.ts']);
  expect(server.spaces.me.get('project github.com/o/app')!.fields.project_folder).toBe(app);
});

test('a folder without git is a project whose path never becomes a key; an unnamed session says where it ran', async () => {
  const config = loadConfig();
  const r = rows(uuid(1), '/Users/zen/notes');
  m.claude(uuid(1), [r.prompt('my private question')]);
  await sync();
  expect(ids('me')[0]).toMatch(/^project folder:[0-9a-f]{32}$/);
  expect(server.spaces.me.get(session(1))!.fields.name).toBe('Claude Code in notes, 2026-12-26 01:00 UTC');
  expect(JSON.stringify(server.requests)).not.toContain('private question');
  saveConfig({ ...config, titles: 'prompts' });
  await sync();
  expect(server.spaces.me.get(session(1))!.fields.name).toBe('my private question');
});

test('the team sees shared projects only, and nothing about the others', async () => {
  const open = m.repo('open', 'git@github.com:o/open.git');
  const mine = m.repo('mine', 'git@github.com:o/mine.git');
  const hidden = m.repo('work/hidden', 'git@github.com:o/hidden.git');
  share({ 'github.com/o/open': 'team', [join(m.dir, 'work')]: 'off' });
  const a = rows(uuid(1), open);
  m.claude(uuid(1), [a.prompt('x'), ...[open, mine, hidden].map((p) => a.edit(join(p, 'f.ts'))), a.pr('https://github.com/o/mine/pull/1'), a.pr('https://github.com/o/hidden/pull/2')]);
  const b = rows(uuid(2), mine);
  m.claude(uuid(2), [b.prompt('x'), ...[open, mine, hidden].map((p) => b.edit(join(p, 'g.ts')))]);
  m.claude(uuid(3), [rows(uuid(3), hidden).prompt('x')]);
  await sync();
  expect(ids('team')).toEqual(['project github.com/o/open', 'repo github.com/o/open', session(1)]);
  expect(server.spaces.team.get(session(1))!.fields.session_files).toEqual(['f.ts']);
  expect(server.spaces.team.get('project github.com/o/open')!.fields).toEqual({ name: 'open' });
  expect(server.spaces.me.get(session(2))!.links.worked_on!.map((l) => l.key)).toEqual(['github.com/o/mine', 'github.com/o/open']);
  expect(JSON.stringify(server.requests)).not.toContain('hidden');
  expect(JSON.stringify(server.syncs().filter((r) => r.body.visibility === 'team'))).not.toContain('mine');
});

test('a second checkout of a repo in a folder that is off keeps the repo off', async () => {
  const one = m.repo('one', 'git@github.com:o/app.git');
  const two = m.repo('work/two', 'git@github.com:o/app.git');
  share({ [join(m.dir, 'work')]: 'off' }, 'team');
  m.claude(uuid(1), [rows(uuid(1), one).prompt('x')]);
  m.claude(uuid(2), [rows(uuid(2), two).prompt('x')]);
  await sync();
  expect([...ids('me'), ...ids('team')]).toEqual([]);
});

test('what stops being shared leaves the team first, and links from private sessions survive the move', async () => {
  const app = m.repo('app', 'git@github.com:o/app.git');
  const lib = m.repo('lib', 'git@github.com:o/lib.git');
  const a = rows(uuid(1), app);
  m.claude(uuid(1), [a.prompt('x')]);
  const b = rows(uuid(2), lib);
  m.claude(uuid(2), [b.prompt('x'), b.edit(join(app, 'a.ts'))]);
  share({ 'github.com/o/app': 'team' });
  await sync();
  expect(ids('team')).toContain(session(1));
  const linked = () => server.spaces.me.get(session(2))!.links.worked_on!.map((l) => l.key);
  expect(linked()).toEqual(['github.com/o/lib', 'github.com/o/app']);

  share({});
  const from = server.syncs().length;
  await sync();
  expect(server.syncs()[from]!.body).toMatchObject({ visibility: 'me' });
  expect(server.syncs()[from]!.body.entries.map((e: { key: string }) => e.key).sort()).toEqual([`claude-code:${uuid(1)}`, 'github.com/o/app', 'github.com/o/app']);
  expect(ids('team')).toEqual([]);
  expect(ids('me')).toContain(session(1));
  expect(linked()).toEqual(['github.com/o/lib', 'github.com/o/app']);

  share({ 'github.com/o/app': 'team' });
  await sync();
  expect(ids('me')).not.toContain(session(1));
  // It had a folder while it was private, and the team must not learn it from the move.
  expect(server.spaces.team.get('project github.com/o/app')!.fields).toEqual({ name: 'app' });
  expect(linked()).toEqual(['github.com/o/lib', 'github.com/o/app']);

  share({}, 'off');
  await sync();
  expect([...ids('me'), ...ids('team')]).toEqual([]);
});

test('a key without team access is refused before anything is sent', async () => {
  await server.close();
  server = await fakeServer({ team: false });
  saveConfig({ ...loadConfig(), server: server.url });
  share({ 'github.com/o/app': 'team' });
  await expect(sync()).rejects.toThrow(/cannot write for your team/);
  expect(server.syncs()).toHaveLength(0);
});

test('a long history goes in batches, in an order where links always point back', async () => {
  const app = m.repo('app', 'git@github.com:o/app.git');
  // Each session continues the next one in the list, the worst order there is.
  for (let i = 1; i <= 900; i++) {
    const r = rows(uuid(i), app);
    const fork = i < 900 ? [{ ...r.prompt('old'), forkedFrom: { sessionId: uuid(i + 1), messageUuid: 'x' } }] : [];
    m.claude(uuid(i), [...fork, r.prompt('x'), r.edit(join(app, `${i}.ts`))]);
  }
  expect(await sync()).toMatchObject({ sent: 902, refused: [] });
  expect(server.syncs().length).toBeGreaterThan(2);
  for (const s of server.syncs()) expect(s.body.entries.length).toBeLessThanOrEqual(500);
  expect(server.spaces.me.get(session(5))!.links.continues).toEqual([{ kind: 'session', key: `claude-code:${uuid(6)}` }]);
});

test('waits as long as a busy server asks, and goes on without an entry it refuses', async () => {
  const app = m.repo('app');
  for (const n of [1, 2]) m.claude(uuid(n), [rows(uuid(n), app).prompt('x')]);
  const config = loadConfig();
  const logs = new Logs();
  await logs.scan(config);
  server.state.failNext.push({ status: 429, headers: { 'retry-after': '1' } }, { status: 502 });
  server.state.refuse = `claude-code:${uuid(2)}`;
  const mirror = new Mirror(new Api(server.url, 'k', undefined, 10), 'x');
  const started = Date.now();
  const outcome = await mirror.bring(planOf(config, logs));
  expect(Date.now() - started).toBeGreaterThanOrEqual(990);
  expect(outcome).toMatchObject({ sent: 2, refused: [{ entry: session(2), reason: 'refused' }] });
  const n = server.syncs().length;
  await mirror.bring(planOf(config, logs));
  expect(server.syncs()).toHaveLength(n);
});

test('a failure in the middle is picked up where it stopped', async () => {
  const app = m.repo('app');
  m.claude(uuid(1), [rows(uuid(1), app).prompt('x')]);
  const config = loadConfig();
  const logs = new Logs();
  await logs.scan(config);
  server.state.failNext.push({ status: 409, body: { error: 'conflict', message: 'too many facts' } });
  const mirror = new Mirror(new Api(server.url, 'k', undefined, 1), 'x');
  await expect(mirror.bring(planOf(config, logs))).rejects.toThrow('too many facts');
  expect((await mirror.bring(planOf(config, logs))).sent).toBe(2);
});

test('the key is kept from others and never sent in the open', () => {
  expect(() => serverUrl('http://graph.example.org')).toThrow(/not encrypted/);
  expect(serverUrl('graph.example.org/x')).toBe('https://graph.example.org');
  expect(serverUrl('http://localhost:3000')).toBe('http://localhost:3000');
  expect(serverUrl('http://10.0.0.2:3000', true)).toBe('http://10.0.0.2:3000');
  const home = process.env.REBOX_CLIENT_HOME!;
  for (const f of readdirSync(home)) expect(statSync(join(home, f)).mode & 0o077, f).toBe(0);
  const unlock = lock();
  unlock();
});

test('a redirect does not take the key along', async () => {
  server.state.failNext.push({ status: 302, headers: { location: 'https://evil.example/v0/sync' } });
  await expect(new Api(server.url, 'k').declare()).rejects.toThrow(/moved to https:\/\/evil\.example/);
});

test('running: new work, new settings and a server that was away all arrive by themselves', async () => {
  const app = m.repo('app', 'git@github.com:o/app.git');
  const r = rows(uuid(1), app);
  const path = m.claude(uuid(1), [r.prompt('x')]);
  const stop = new AbortController();
  const lines: string[] = [];
  const done = loop({ signal: stop.signal, log: (l) => lines.push(l), everyMs: 50, fullMs: 60_000 });
  const until = async (check: () => boolean) => {
    for (let i = 0; i < 200; i++) {
      if (check()) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(`gave up waiting; log: ${lines.join(' | ')}`);
  };
  const fields = () => (server.spaces.me.get(session(1)) ?? server.spaces.team.get(session(1)))?.fields;
  await until(() => fields()?.session_prompts === 1);
  appendFileSync(path, jsonl([r.prompt('again'), r.title('Now it has a name')]));
  await until(() => fields()?.session_prompts === 2 && fields()?.name === 'Now it has a name');
  server.state.failNext.push({ status: 503 });
  appendFileSync(path, jsonl([r.prompt('third')]));
  await until(() => fields()?.session_prompts === 3);
  share({ 'github.com/o/app': 'team' });
  await until(() => server.spaces.team.has(session(1)));
  stop.abort();
  await done;
  expect(lines[0]).toBe('connected to Test graph as Zen');
}, 20_000);
