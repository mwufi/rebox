import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

/** A machine of its own: settings, logs and code in a new folder. */
export function machine() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'rebox-client-')));
  process.env.REBOX_CLIENT_HOME = join(dir, 'client');
  process.env.CLAUDE_CONFIG_DIR = join(dir, 'claude');
  process.env.CODEX_HOME = join(dir, 'codex');
  delete process.env.REBOX_URL;
  delete process.env.REBOX_KEY;
  const write = (path: string, content: string) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
    return join(dir, path);
  };
  return {
    dir,
    write,
    repo(path: string, remote?: string) {
      const at = join(dir, path);
      mkdirSync(at, { recursive: true });
      execFileSync('git', ['init', '-q', at]);
      if (remote) execFileSync('git', ['-C', at, 'remote', 'add', 'origin', remote]);
      return at;
    },
    claude: (id: string, rows: object[]) => write(`claude/projects/-x/${id}.jsonl`, jsonl(rows)),
    codex: (id: string, rows: object[]) => write(`codex/sessions/2026/12/26/rollout-2026-12-26T01-00-00-${id}.jsonl`, jsonl(rows)),
  };
}

export const jsonl = (rows: object[]) => rows.map((r) => `${JSON.stringify(r)}\n`).join('');
export const uuid = (n: number) => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`;

/** The rows Claude Code writes, as of version 2.1. */
export function rows(id: string, cwd: string) {
  let n = 0;
  const at = () => new Date(Date.UTC(2026, 11, 26, 1, n++)).toISOString();
  const common = () => ({ uuid: `row-${n}`, isSidechain: false, sessionId: id, cwd, gitBranch: 'main', version: '2.1.358', timestamp: at() });
  return {
    prompt: (content: unknown, more = {}) => ({ type: 'user', message: { role: 'user', content }, ...common(), ...more }),
    edit: (file_path: string, name = 'Edit', more = {}) => ({
      type: 'assistant',
      message: { role: 'assistant', model: 'claude-opus-5-6', content: [{ type: 'tool_use', name, input: { file_path, new_string: 'CODE' } }] },
      ...common(),
      ...more,
    }),
    title: (aiTitle: string) => ({ type: 'ai-title', aiTitle, sessionId: id }),
    named: (customTitle: string) => ({ type: 'custom-title', customTitle, sessionId: id }),
    pr: (prUrl: string) => ({ type: 'pr-link', prUrl, prNumber: 1, sessionId: id, timestamp: at() }),
  };
}

interface Stored {
  fields: Record<string, unknown>;
  links: Record<string, { kind: string; key: string }[]>;
}
/** A server that keeps to docs/PROTOCOL.md as far as the client can tell. */
export async function fakeServer(opts: { team?: boolean; graph?: string } = {}) {
  const spaces: Record<string, Map<string, Stored>> = { me: new Map(), team: new Map() };
  const requests: { path: string; body: any }[] = [];
  const state = { failNext: [] as { status: number; headers?: Record<string, string>; body?: object }[], refuse: null as string | null };
  const unlink = (space: string, id: string) => {
    for (const e of spaces[space]!.values()) for (const [p, links] of Object.entries(e.links)) e.links[p] = links.filter((l) => `${l.kind} ${l.key}` !== id);
  };
  const server: Server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : null;
    const reply = (status: number, json: object, headers = {}) => res.writeHead(status, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(json));
    requests.push({ path: req.url!, body });
    const fail = req.method === 'POST' ? state.failNext.shift() : undefined;
    if (fail) return reply(fail.status, fail.body ?? { error: 'x', message: 'failed' }, fail.headers);
    if (req.url === '/v0/server') {
      return reply(200, { id: opts.graph ?? 'graph1', name: 'Test graph', you: { id: 'zen', name: 'Zen', can: { team: true }, app: { id: 'a', source: 'sessions', team: opts.team ?? true } } });
    }
    if (req.url === '/v0/vocabulary') return reply(200, { added: { kinds: [], predicates: [] } });
    if (req.url !== '/v0/sync') return reply(404, { error: 'not_found', message: 'no' });
    const [space, other] = body.visibility === 'team' ? ['team', 'me'] : ['me', 'team'];
    const here = new Set(body.entries.map((e: any) => `${e.kind} ${e.key}`));
    const known = (id: string) => here.has(id) || spaces[space]!.has(id) || (space === 'me' && spaces.team!.has(id));
    const details: { index: number; message: string }[] = [];
    body.entries.forEach((e: any, index: number) => {
      if (!e.fields.name) details.push({ index, message: 'a new entry needs a name' });
      if (e.key === state.refuse) details.push({ index, message: 'refused' });
      for (const l of Object.values(e.links).flat() as any[]) if (!known(`${l.kind} ${l.key}`)) details.push({ index, message: `${l.key} is not known` });
    });
    if (details.length) return reply(400, { error: 'validation', details });
    for (const r of body.remove ?? []) {
      spaces[space]!.delete(`${r.kind} ${r.key}`);
      unlink(space, `${r.kind} ${r.key}`);
      if (space === 'team') unlink('me', `${r.kind} ${r.key}`);
    }
    for (const { kind, key, fields, links } of body.entries) {
      // A field that is left out stays as it was, also in a move to "me". A move to the team takes only what is sent.
      const before = spaces[space]!.get(`${kind} ${key}`) ?? (space === 'me' ? spaces.team!.get(`${kind} ${key}`) : undefined);
      const now = Object.fromEntries(Object.entries({ ...before?.fields, ...fields }).filter(([, value]) => value !== null));
      spaces[space]!.set(`${kind} ${key}`, { fields: now, links: structuredClone(links) });
      spaces[other]!.delete(`${kind} ${key}`);
      if (space === 'me') unlink('team', `${kind} ${key}`);
    }
    reply(200, { entries: [], written: 1, deleted: 0 });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    spaces: spaces as { me: Map<string, Stored>; team: Map<string, Stored> },
    requests,
    state,
    syncs: () => requests.filter((r) => r.path === '/v0/sync'),
    close: () => new Promise((r) => (server.closeAllConnections(), server.close(r))),
  };
}
