#!/usr/bin/env node
/** rebox-client: keeps a Rebox server up to date with the agent sessions on this machine. */
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { Api, serverUrl } from './api.js';
import { command } from './command.js';
import { AUDIENCES, configPath, expand, loadConfig, saveConfig, type Audience, type Config } from './config.js';
import { holder, lock } from './files.js';
import { Logs } from './logs.js';
import type { Entry } from './plan.js';
import { parseRemote, Places } from './projects.js';
import { apiOf, checkCard, declare, loop, machineName, mayShare, open, planOf } from './run.js';
import { logPath, serviceInstalled, startService, stopService } from './service.js';

const HELP = `rebox-client: keeps a Rebox server up to date with the agent sessions on this machine

Start each command with: ${command('').trim()}

  connect <address> [--team]    connect to a server; asks for a key or an account token
  preview [--json]              show what would be sent, without sending it
  sync                          send what is new, once
  start / stop                  keep sending in the background, also after a restart
  run                           the same in this window
  status                        what is connected, running and shared
  share                         list who sees what
  share <folder or repo> me|team|off
  share --default me|team|off
  titles names|prompts          for a session without a name: send only when and where it ran,
                                or also the first words of its first prompt
  disconnect [--keep]           remove everything this machine sent (or keep it) and forget the key

Sent: names, times, models, branches, prompt counts, the names of changed files, projects, repos and
pull requests. Never sent: what you and the agent wrote, code, or files outside a project.
Settings: ${configPath().replace(homedir(), '~')}`;

const say = (text: string): void => void process.stdout.write(`${text}\n`);

/** Reads one line without showing it when typed, or from a pipe. */
async function secret(question: string): Promise<string> {
  const { stdin, stderr } = process;
  if (!stdin.isTTY) {
    let all = '';
    for await (const chunk of stdin) all += chunk;
    return all.trim();
  }
  stderr.write(question);
  const rl = createInterface({ input: stdin, output: stderr, terminal: true });
  (rl as unknown as { _writeToOutput: () => void })._writeToOutput = () => {};
  const answer = await new Promise<string>((resolve) => {
    rl.once('line', resolve);
    rl.once('close', () => resolve(''));
  });
  rl.close();
  stderr.write('\n');
  return answer.trim();
}

async function connect(address: string | undefined, flags: { team?: boolean; insecure?: boolean }): Promise<void> {
  if (!address) throw new Error(`which server? ${command('connect https://graph.example.org')}`);
  const config = loadConfig();
  const server = serverUrl(address, flags.insecure);
  let key = process.env.REBOX_KEY ?? (await secret('Key (Settings → Apps on your server) or account token: '));
  if (!/^rbx[cu]_/.test(key)) throw new Error('that is not a key: it starts with rbxc_, or rbxu_ for an account token');
  let api = new Api(server, key);
  const card = await api.card();
  if (!card.you?.id) throw new Error('the server does not know this key');
  // The words need an account that may add them, which the narrow key then does not have to be.
  await declare(api);
  if (key.startsWith('rbxu_')) {
    // Keep a key that can only write sessions, not one that can do all the account can.
    key = (await api.newApp(`Sessions on ${machineName()}`, Boolean(flags.team))).key;
    api = new Api(server, key);
  }
  const next: Config = { ...config, server, key, insecure: flags.insecure || undefined };
  checkCard(await api.card(), next);
  saveConfig(next);
  say(`Connected to ${card.name} as ${card.you.name ?? card.you.id}. Sessions are visible to ${words(config.share.default)}.`);
  if (holder()) return say('The client that is already running goes on with the new key.');
  say(`Next, see what it would send:\n  ${command('preview')}\nThen keep it running in the background:\n  ${command('start')}`);
}

const words = (a: Audience) => ({ me: 'only you', team: 'you and your team', off: 'nobody (not sent)' })[a];

const count = (entries: readonly Entry[], kind: string) => entries.filter((e) => e.kind === kind).length;

async function preview(json: boolean): Promise<void> {
  const config = loadConfig();
  const logs = new Logs();
  await logs.scan(config);
  const entries = planOf(config, logs);
  if (json) return say(JSON.stringify(entries, null, 2));
  for (const v of ['me', 'team'] as const) {
    const seen = entries.filter((e) => e.visibility === v);
    if (!seen.length) continue;
    say(`\nVisible to ${words(v)}: ${count(seen, 'session')} sessions, ${count(seen, 'project')} projects, ${count(seen, 'repo')} repos, ${count(seen, 'pullrequest')} pull requests`);
    const names = new Map(entries.map((e) => [`${e.kind} ${e.key}`, String(e.fields.name)]));
    const latest = seen.filter((e) => e.kind === 'session').sort((a, b) => (String(a.fields.session_last_active_at) < String(b.fields.session_last_active_at) ? 1 : -1));
    for (const s of latest.slice(0, 15)) {
      const where = s.links.worked_on!.map((l) => names.get(`project ${l.key}`)).join(', ');
      say(`  ${String(s.fields.session_last_active_at).slice(0, 10)}  ${s.fields.name}${where ? `  [${where}]` : ''}`);
    }
    if (latest.length > 15) say(`  … and ${latest.length - 15} more`);
  }
  if (!entries.length) say('No sessions found.');
  say(`\nNothing was sent. Every field: ${command('preview --json')}`);
}

async function sync(): Promise<void> {
  const unlock = lock();
  try {
    const config = loadConfig();
    const logs = new Logs();
    const { mirror, card } = await open(config);
    await logs.scan(config);
    const entries = planOf(config, logs);
    // After planning, which finds the projects: a worktree may be gone by the next time.
    logs.save();
    const { sent, removed, refused } = await mirror.bring(entries);
    say(`${card.name}: updated ${sent}, removed ${removed}, holds ${mirror.size} entries from this machine`);
    for (const r of refused) say(`  refused ${r.entry}: ${r.reason}`);
    if (refused.length) process.exitCode = 1;
  } finally {
    unlock();
  }
}

async function run(): Promise<void> {
  const unlock = lock();
  const stop = new AbortController();
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, () => stop.abort());
  try {
    await loop({ signal: stop.signal, log: (m) => say(`${new Date().toISOString()} ${m}`) });
  } finally {
    unlock();
  }
}

async function status(): Promise<void> {
  const config = loadConfig();
  const pid = holder();
  say(`Server:     ${config.server ?? 'not connected'}`);
  say(`Running:    ${pid ? `yes${pid > 0 ? ` (process ${pid})` : ''}` : 'no'}${serviceInstalled() ? `, in the background; log: ${logPath()}` : ''}`);
  say(`Visible to: ${words(config.share.default)}, unless a rule says otherwise`);
  for (const [where, who] of Object.entries(config.share.rules)) say(`            ${where}: ${words(who)}`);
  if (!config.server || !config.key) return;
  const card = await apiOf(config).card();
  checkCard(card, config);
  say(`Account:    ${card.you.name ?? card.you.id} on ${card.name}${mayShare(card) ? ', can share with the team' : ''}`);
}

async function share(where: string | undefined, who: string | undefined, byDefault: string | undefined): Promise<void> {
  const config = loadConfig();
  const audience = byDefault ?? who;
  if (audience === undefined) {
    if (where) throw new Error(`who should see it? ${command('share <folder or repo> me|team|off')}`);
    say(`default: ${words(config.share.default)}`);
    for (const [rule, a] of Object.entries(config.share.rules)) say(`${rule}: ${words(a)}`);
    return;
  }
  if (!AUDIENCES.includes(audience as Audience)) throw new Error(`"${audience}" is not one of me, team, off`);
  if (audience === 'team') {
    if (config.server && config.key && !mayShare(await apiOf(config).card())) {
      throw new Error('this key cannot write for your team. Connect again with --team; the account has to be an editor');
    }
  }
  let what = 'Everything else';
  if (byDefault !== undefined) config.share.default = audience as Audience;
  else {
    what = ruleFor(where!);
    config.share.rules[what] = audience as Audience;
  }
  saveConfig(config);
  say(`${what}: visible to ${words(audience as Audience)}. ${holder() ? 'The running client applies it now.' : `To apply it: ${command('sync')}`}`);
}

/** A repo by its address; a folder inside one means that repo; any other folder covers what is in it. */
function ruleFor(where: string): string {
  const path = expand(where);
  if (/^[~./]/.test(where) || existsSync(path)) {
    if (!existsSync(path)) throw new Error(`${path} does not exist`);
    const place = new Places().repository(path);
    return place?.repo?.key ?? place?.home ?? path;
  }
  const repo = parseRemote(/^[\w-]+\/[\w.-]+$/.test(where) ? `https://github.com/${where}` : /^[a-z]+:\/\/|@/.test(where) ? where : `https://${where}`);
  if (!repo) throw new Error(`"${where}" is neither a folder nor a repo such as github.com/owner/name`);
  return repo.key;
}

async function disconnect(keep: boolean): Promise<void> {
  const config = loadConfig();
  if (stopService()) say('Stopped the background client.');
  for (let i = 0; i < 20 && holder(); i++) await new Promise((r) => setTimeout(r, 250));
  const unlock = lock();
  try {
    if (!keep) {
      const { mirror } = await open({ ...config, share: { default: 'me', rules: {} } });
      const { removed } = await mirror.bring([]);
      say(`Removed ${removed} entries from the server.`);
    }
    delete config.server;
    delete config.key;
    saveConfig(config);
    say('Forgot the key. End it on the server too, under Settings → Apps.');
  } finally {
    unlock();
  }
}

async function main(): Promise<void> {
  const { values: flags, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      team: { type: 'boolean' },
      insecure: { type: 'boolean' },
      json: { type: 'boolean' },
      keep: { type: 'boolean' },
      default: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  const [name, a, b] = positionals;
  if (flags.help || !name || name === 'help') return say(HELP);
  switch (name) {
    case 'connect':
      return connect(a, flags);
    case 'preview':
      return preview(Boolean(flags.json));
    case 'sync':
      return sync();
    case 'run':
      return run();
    case 'start':
      await open(loadConfig());
      startService();
      return say(`Running in the background. Log: ${logPath()}`);
    case 'stop':
      return say(stopService() ? 'Stopped.' : 'It was not running in the background.');
    case 'status':
      return status();
    case 'share':
      return share(a, b, flags.default);
    case 'titles': {
      if (a !== 'names' && a !== 'prompts') throw new Error('titles is names or prompts');
      saveConfig({ ...loadConfig(), titles: a });
      return say(a === 'prompts' ? 'Sessions without a name show the first words of their first prompt.' : 'Only names given to sessions are sent.');
    }
    case 'disconnect':
      return disconnect(Boolean(flags.keep));
    default:
      throw new Error(`there is no command "${name}". See ${command('help')}`);
  }
}

main().catch((err: unknown) => {
  process.stderr.write(`rebox-client: ${(err as Error).message}\n`);
  process.exitCode = 1;
});
