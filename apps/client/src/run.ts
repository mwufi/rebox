/** One pass from the logs to the server, and the loop that keeps doing it. */
import { existsSync, statSync, watch, type FSWatcher } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { Api, ApiError, serverUrl, SOURCE, Unavailable, type Card } from './api.js';
import { command } from './command.js';
import { configPath, loadConfig, type Config } from './config.js';
import { Logs, roots } from './logs.js';
import { plan, type Entry } from './plan.js';
import { codexNames } from './sources/codex.js';
import { Mirror } from './sync.js';

export const machineName = () => hostname().replace(/\.(local|lan|home)$/, '');

export function apiOf(config: Config, signal?: AbortSignal): Api {
  // The environment wins, for a container or a script. It is never written to the settings.
  const [server, key] = [process.env.REBOX_URL ?? config.server, process.env.REBOX_KEY ?? config.key];
  if (!server || !key) throw new Error(`not connected yet. Run: ${command('connect <address of your server>')}`);
  return new Api(serverUrl(server, config.insecure), key, signal);
}

export const planOf = (config: Config, logs: Logs): Entry[] => plan(config, logs.places, logs.drafts(), codexNames());

/** What is wrong with a key, before anything is sent with it. */
export function checkCard(card: Card, config: Config): void {
  if (!card.you?.id) throw new Error('the server does not know this key. Make a new one and connect again');
  if (card.you.app && card.you.app.source !== SOURCE) throw new Error(`this key is for ${card.you.app.source ?? 'reading only'}. Make one with the source "${SOURCE}"`);
  if (wantsTeam(config) && !mayShare(card)) {
    throw new Error(`this key cannot write for your team. Connect again with --team, or keep everything to yourself: ${command('share --default me')}`);
  }
}
export const wantsTeam = (config: Config) => config.share.default === 'team' || Object.values(config.share.rules).includes('team');
export const mayShare = (card: Card) => Boolean(card.you.can.team) && (!card.you.app || card.you.app.team);

/** Says hello: who are we here, and does the server know our words? */
export async function open(config: Config, signal?: AbortSignal): Promise<{ mirror: Mirror; card: Card }> {
  const api = apiOf(config, signal);
  const card = await api.card();
  checkCard(card, config);
  await declare(api);
  return { card, mirror: new Mirror(api, `${card.id}\n${card.you.id}`) };
}

export async function declare(api: Api): Promise<void> {
  try {
    await api.declare();
  } catch (err) {
    if (err instanceof ApiError && err.status === 403) {
      throw new Error('this graph has no sessions and projects yet, and only a steward or owner can add them. Ask one to connect a client once, then try again');
    }
    if (err instanceof ApiError && err.code === 'needs_template') throw new Error('this graph is not set up yet. Open it in a browser, pick a template (Blank is fine), then try again');
    throw err;
  }
}


export interface LoopOptions {
  signal: AbortSignal;
  log: (message: string) => void;
  /** At most one pass in this time while a session is busy. */
  everyMs?: number;
  /** Look at every log this often, in case the system did not tell us about one. */
  fullMs?: number;
}

export async function loop({ signal, log, everyMs = 3000, fullMs = 60_000 }: LoopOptions): Promise<void> {
  const logs = new Logs();
  const changed = new Set<string>();
  const watchers = new Map<string, FSWatcher>();
  let wake: (() => void) | null = null;
  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        wake = null;
        resolve();
      };
      const timer = setTimeout(done, ms);
      wake = done;
      if (signal.aborted) done();
    });
  signal.addEventListener('abort', () => wake?.(), { once: true });

  const follow = (config: Config) => {
    for (const { root } of roots(config)) {
      if (watchers.has(root) || !existsSync(root)) continue;
      try {
        const w = watch(root, { recursive: true }, (_event, name) => {
          if (!name) return;
          changed.add(join(root, String(name)));
          wake?.();
        });
        w.on('error', () => {
          w.close();
          watchers.delete(root);
        });
        watchers.set(root, w);
      } catch {
        // The full look every minute finds changes too.
      }
    }
  };

  const settingsTime = () => (existsSync(configPath()) ? statSync(configPath()).mtimeMs : 0);
  let connected: { mirror: Mirror; settings: number; config: Config } | null = null;
  let [lastFull, lastSave, failures, lastProblem] = [0, Date.now(), 0, ''];
  try {
    while (!signal.aborted) {
      let wait = everyMs;
      try {
        const settings = settingsTime();
        if (!connected || connected.settings !== settings) {
          const config = loadConfig();
          const { mirror, card } = await open(config, signal);
          connected = { mirror, settings: settingsTime(), config };
          log(`connected to ${card.name} as ${card.you.name ?? card.you.id}`);
          lastFull = 0;
        }
        const { config, mirror } = connected;
        follow(config);
        const full = Date.now() - lastFull >= fullMs;
        const some = [...changed];
        changed.clear();
        const news = full ? await logs.scan(config) : some.length ? await logs.scan(config, some) : 0;
        if (full) lastFull = Date.now();
        if (news || full || failures) {
          const { sent, removed, refused } = await mirror.bring(planOf(config, logs));
          if (sent || removed) log(`updated ${sent}${removed ? `, removed ${removed}` : ''}`);
          for (const r of refused) log(`the server refused ${r.entry}: ${r.reason}`);
        }
        if (failures) log('working again');
        [failures, lastProblem] = [0, ''];
      } catch (err) {
        if (signal.aborted) break;
        const problem = (err as Error).message;
        // A key that ended or a role that changed does not mend itself in seconds.
        wait = err instanceof Unavailable ? Math.min(5000 * 2 ** failures, 300_000) : 300_000;
        if (problem !== lastProblem) log(`${problem}. Trying again`);
        failures++;
        lastProblem = problem;
        connected = null;
      }
      if (Date.now() - lastSave > 30_000) {
        logs.save();
        lastSave = Date.now();
      }
      await rest(wait);
    }
  } finally {
    logs.save();
    for (const w of watchers.values()) w.close();
  }

  /** Waits at least `ms`, then on until a log or the settings change or a full look is due. */
  async function rest(ms: number): Promise<void> {
    const settings = settingsTime();
    const until = Date.now() + ms;
    while (!signal.aborted && Date.now() < until && settingsTime() === settings) await pauseAtMost(until - Date.now());
    if (failures) return;
    while (!signal.aborted && !changed.size && Date.now() - lastFull < fullMs && settingsTime() === settings) await sleep(1000);
  }
  function pauseAtMost(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', done);
        resolve();
      };
      const timer = setTimeout(done, Math.min(ms, 1000));
      signal.addEventListener('abort', done, { once: true });
    });
  }
}
