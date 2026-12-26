import { appendFileSync, rmSync, writeFileSync } from 'node:fs';
import { beforeEach, expect, test } from 'vitest';
import { command } from '../src/command.js';
import { loadConfig } from '../src/config.js';
import { Logs } from '../src/logs.js';
import { parseRemote } from '../src/projects.js';
import { cleanLine, redact } from '../src/redact.js';
import { jsonl, machine, rows, uuid } from './helpers.js';

let m: ReturnType<typeof machine>;
beforeEach(() => {
  m = machine();
});
const drafts = async () => {
  const logs = new Logs();
  await logs.scan(loadConfig());
  logs.save();
  return logs.drafts();
};

test('Claude Code: titles, times, prompts, files and pull requests, but no contents', async () => {
  const r = rows(uuid(1), '/code/app');
  m.claude(uuid(1), [
    r.prompt('please fix the SECRET thing'),
    r.prompt('<command-name>/clear</command-name>'),
    r.prompt([{ type: 'tool_result', content: 'OUTPUT' }]),
    r.prompt('caveat', { isMeta: true }),
    r.edit('/code/app/src/a.ts'),
    r.edit('/code/app/src/a.ts', 'Write'),
    r.edit('/code/app/src/read-only.ts', 'Read'),
    r.title('Fix the export'),
    r.pr('https://github.com/mwufi/rebox/pull/12'),
    r.prompt([{ type: 'text', text: 'now ship it' }]),
  ]);
  const [d] = await drafts();
  expect(d).toMatchObject({ id: uuid(1), title: 'Fix the export', prompts: 2, model: 'claude-opus-5-6', branch: 'main', cwd: '/code/app' });
  expect(d!.files).toEqual(['/code/app/src/a.ts']);
  expect(d!.prs).toEqual([{ url: 'https://github.com/mwufi/rebox/pull/12' }]);
  expect(d!.startedAt! < d!.lastAt!).toBe(true);
  expect(JSON.stringify(d)).not.toMatch(/OUTPUT|CODE/);
});

test('a name given by the person wins over one made up later', async () => {
  const r = rows(uuid(1), '/code/app');
  m.claude(uuid(1), [r.prompt('x'), r.named('Mine'), r.title('Generated')]);
  expect((await drafts())[0]!.title).toBe('Mine');
});

test('subagents count towards their session, in both places Claude Code has kept them', async () => {
  const r = rows(uuid(1), '/code/app');
  m.claude(uuid(1), [r.prompt('x')]);
  m.write(`claude/projects/-x/${uuid(1)}/subagents/agent-a1.jsonl`, jsonl([r.prompt('go', { isSidechain: true }), r.edit('/code/app/new.ts', 'Write', { isSidechain: true })]));
  m.write('claude/projects/-x/agent-b2.jsonl', jsonl([r.edit('/code/app/old.ts', 'Write', { isSidechain: true })]));
  const all = await drafts();
  expect(all).toHaveLength(1);
  expect(all[0]).toMatchObject({ prompts: 1 });
  expect(all[0]!.files.sort()).toEqual(['/code/app/new.ts', '/code/app/old.ts']);
});

test('a fork continues its session and does not repeat its work', async () => {
  const old = rows(uuid(1), '/code/app');
  const own = rows(uuid(2), '/code/app');
  m.claude(uuid(2), [
    { ...old.prompt('first'), sessionId: uuid(2), forkedFrom: { sessionId: uuid(1), messageUuid: 'row-0' } },
    { ...old.edit('/code/app/a.ts'), sessionId: uuid(2), forkedFrom: { sessionId: uuid(1), messageUuid: 'row-1' } },
    own.prompt('second'),
  ]);
  expect((await drafts())[0]).toMatchObject({ continues: uuid(1), prompts: 1, files: [] });
});

test('Codex: sessions, patches, names and subagents', async () => {
  const meta = (id: string, more = {}) => ({ timestamp: '2026-12-26T01:00:00.000Z', type: 'session_meta', payload: { id, timestamp: '2026-12-26T01:00:00.000Z', cwd: '/code/app', git: { branch: 'dev', repository_url: 'git@github.com:o/app.git' }, ...more } });
  const event = (type: string, payload: object) => ({ timestamp: '2026-12-26T01:05:00.000Z', type, payload });
  m.codex(uuid(1), [
    meta(uuid(1), { forked_from_id: uuid(9) }),
    meta(uuid(9), { cwd: '/elsewhere' }),
    event('turn_context', { cwd: '/code/app', model: 'gpt-5-codex' }),
    event('event_msg', { type: 'user_message', message: 'hello' }),
    event('response_item', { type: 'custom_tool_call', name: 'apply_patch', input: '*** Begin Patch\n*** Update File: src/a.py\n@@\n-x\n+y\n*** Move to: src/b.py\n*** End Patch' }),
    event('response_item', { type: 'function_call', name: 'shell', arguments: JSON.stringify({ command: ['apply_patch', '*** Begin Patch\n*** Add File: c.py\n+z\n*** End Patch'] }) }),
  ]);
  m.codex(uuid(2), [meta(uuid(2), { source: { subagent: { thread_spawn: { parent_thread_id: uuid(1), depth: 1 } } } }), event('event_msg', { type: 'patch_apply_end', success: true, changes: { '/code/app/d.py': {} } })]);
  const all = await drafts();
  expect(all).toHaveLength(1);
  expect(all[0]).toMatchObject({ agent: 'codex', continues: uuid(9), model: 'gpt-5-codex', branch: 'dev', remote: 'git@github.com:o/app.git', cwd: '/code/app', prompts: 1 });
  expect(all[0]!.files).toEqual(['/code/app/src/a.py', '/code/app/src/b.py', '/code/app/c.py', '/code/app/d.py']);
});

test('Codex: prompts and changes recorded as items, without counting one twice', async () => {
  const row = (payload: object) => ({ timestamp: '2026-12-26T01:05:00.000Z', type: 'event_msg', payload });
  const item = (i: object) => row({ type: 'item_completed', thread_id: uuid(1), turn_id: 't', item: i });
  const say = (words: string) => item({ type: 'UserMessage', id: 'u', content: [{ type: 'text', text: words, text_elements: [] }] });
  m.codex(uuid(1), [
    { timestamp: '2026-12-26T01:00:00.000Z', type: 'session_meta', payload: { id: uuid(1), cwd: '/code/app' } },
    row({ type: 'user_message', message: 'first' }),
    say('first'),
    say('second'),
    item({ type: 'AgentMessage', id: 'a', content: [{ type: 'Text', text: 'REPLY' }] }),
    item({ type: 'FileChange', id: 'f', status: 'completed', changes: { '/code/app/a.py': { type: 'update', unified_diff: 'CODE', move_path: '/code/app/b.py' } } }),
    item({ type: 'FileChange', id: 'g', status: 'declined', changes: { '/code/app/no.py': { type: 'add', content: 'CODE' } } }),
  ]);
  const [d] = await drafts();
  expect(d).toMatchObject({ prompts: 2, prompt: 'first', files: ['/code/app/a.py', '/code/app/b.py'] });
  expect(JSON.stringify(d)).not.toMatch(/REPLY|CODE/);
});

test('reads on where it stopped, waits for whole lines, and starts over when a log is replaced', async () => {
  const r = rows(uuid(1), '/code/app');
  const path = m.claude(uuid(1), [r.prompt('één')]);
  expect((await drafts())[0]!.prompts).toBe(1);
  const next = JSON.stringify(r.prompt('two'));
  appendFileSync(path, next.slice(0, 40));
  expect((await drafts())[0]!.prompts).toBe(1);
  appendFileSync(path, `${next.slice(40)}\nnot json\n`);
  expect((await drafts())[0]!.prompts).toBe(2);
  writeFileSync(path, jsonl([r.prompt('only')]));
  expect((await drafts())[0]!.prompts).toBe(1);
  rmSync(path);
  expect(await drafts()).toHaveLength(1);
});

test('remotes in every spelling are one repo, without the password in them', () => {
  for (const s of ['git@github.com:Mwufi/rebox.git', 'https://github.com/mwufi/rebox', 'https://zen:ghp_abc@github.com/mwufi/rebox.git/', 'ssh://git@github.com:22/mwufi/rebox', 'git@github-work:mwufi/rebox.git']) {
    expect(parseRemote(s)?.key, s).toBe('github.com/mwufi/rebox');
    expect(JSON.stringify(parseRemote(s))).not.toContain('ghp_');
  }
  for (const s of ['/srv/git/x.git', 'file:///srv/x.git', '../x', 'C:\\git\\x', 'mybox:x.git']) expect(parseRemote(s), s).toBeNull();
});

test('secrets are taken out before a line is cut', () => {
  const secrets = ['sk-ant-api03-abcdefghijklmnop', 'ghp_abcdefghijklmnopqrst0123', 'AKIAABCDEFGHIJKLMNOP', 'eyJhbGciOiJI.eyJzdWIiOiIx.abc', 'rbxu_zen_0123456789abcdef', 'xoxb-123456789-abc', '0123456789abcdef0123456789abcdef'];
  for (const s of secrets) expect(redact(`use ${s} here`), s).toBe('use [hidden] here');
  expect(redact('password=hunter2 ok')).toBe('password=[hidden] ok');
  expect(redact('postgres://u:pw@db/x')).toBe('postgres://db/x');
  expect(cleanLine(`${'a '.repeat(76)}ghp_abcdefghijklmnopqrst0123`)).not.toContain('ghp_');
  expect(cleanLine('Fix the token refresh in apps/client')).toBe('Fix the token refresh in apps/client');
  expect(cleanLine('  \n ')).toBeNull();
  const started = Date.now();
  cleanLine('x'.repeat(5_000_000));
  expect(Date.now() - started).toBeLessThan(500);
});

test('a command it prints can be pasted as it is', () => {
  const at = (script: string) => command('start', script, '/Users/zen');
  expect(at('/Users/zen/.local/share/rebox-client/rebox-client.mjs')).toBe('node ~/.local/share/rebox-client/rebox-client.mjs start');
  expect(at('/opt/homebrew/bin/rebox-client')).toBe('rebox-client start');
  expect(at("/Users/zen/Zen's apps/rebox-client.mjs")).toBe("node '/Users/zen/Zen'\\''s apps/rebox-client.mjs' start");
});
