/** What the operator should know: a backup or a bot that fails, a disk that fills up (CONTRACTS §51). */
import { statfs } from 'node:fs/promises';
import type { Config, WatchConfig } from './config.js';
import { NO_VIEW, type Db } from './db.js';

export interface Problem {
  id: string;
  message: string;
}
export interface Health {
  ok: boolean;
  version: string;
  problems: Problem[];
  last_backup: { at: string; file: string; bytes: number } | null;
  disk: { free: number; total: number } | null;
  alerts: boolean;
}

const MIN_FREE_BYTES = 2 * 1024 ** 3;
const NOTHING: WatchConfig = { backupMaxAgeHours: null, alertUrl: null, sources: [] };
const HOUR_MS = 3_600_000;
/** Refused sign-ins, tokens and requests in an hour that are worth a look. Someone who mistypes makes a few. */
const MANY_REFUSALS = 50;
const short = (s: string | null) => (s ?? 'no reason given').trim().split('\n').pop()!.slice(0, 300);

/** `disk` is the file system the API runs on, which holds the database too when Docker runs both. */
export async function checkHealth(db: Db, config: Config, diskPath = '/'): Promise<Health> {
  const problems: Problem[] = [];
  const { backupMaxAgeHours, alertUrl, sources } = config.watch ?? NOTHING;
  const { lastGood, last, bots, stuck, age, refused } = await db.withView(NO_VIEW, async (tx) => {
    const [lastGood] = await tx<{ at: Date; file: string; bytes: string }[]>`select at, file, bytes from backup_run where ok order by at desc limit 1`;
    const [last] = await tx<{ ok: boolean; error: string | null }[]>`select ok, error from backup_run order by at desc limit 1`;
    // A source is broken when its newest finished job gave up after all its retries.
    const bots = await tx<{ source: string; last_error: string | null }[]>`
      select source, last_error from (
        select distinct on (payload->>'source') payload->>'source' as source, status, last_error
        from job where status in ('done', 'failed') and finished_at > now() - interval '14 days'
        order by payload->>'source', finished_at desc) j
      where status = 'failed' order by source`;
    const [{ stuck }] = await tx<[{ stuck: boolean }]>`
      select exists (select 1 from job where status = 'queued' and attempts = 0 and run_after < now() - interval '6 hours')
         and not exists (select 1 from job where status = 'running' or finished_at > now() - interval '6 hours') as stuck`;
    const [{ age }] = await tx<[{ age: number }]>`
      select coalesce(extract(epoch from now() - min(created_at)) * 1000, 0)::float8 as age from server_identity`;
    const refused = await tx<{ address: string | null; times: number }[]>`
      select address, sum(coalesce((detail->>'times')::int, 1))::int as times from security_log
      where action like '%.refused' and at > now() - interval '1 hour' group by address order by times desc`;
    return { lastGood, last, bots, stuck, age, refused };
  });

  if (backupMaxAgeHours !== null) {
    const since = lastGood ? Date.now() - lastGood.at.getTime() : age;
    if (last && !last.ok) problems.push({ id: 'backup', message: `The last backup failed: ${short(last.error)}` });
    else if (since > backupMaxAgeHours * HOUR_MS) {
      problems.push({ id: 'backup', message: lastGood ? `No backup for ${Math.floor(since / HOUR_MS)} hours` : 'There is no backup yet' });
    }
  }
  if (sources.length > 0) {
    for (const b of bots) {
      if (sources.includes(b.source)) problems.push({ id: `bot:${b.source}`, message: `The ${b.source} bot keeps failing: ${short(b.last_error)}` });
    }
    if (stuck) problems.push({ id: 'bots', message: 'The bots have stopped: nothing has picked up their work for 6 hours' });
  }

  const refusals = refused.reduce((n, r) => n + r.times, 0);
  if (refusals >= MANY_REFUSALS) {
    const most = refused[0]!;
    problems.push({ id: 'refused', message: `${refusals} sign-ins or requests were refused in the last hour, ${most.times} of them from ${most.address ?? 'an unknown address'}. See the security log` });
  }

  const fs = await statfs(diskPath).catch(() => null);
  const disk = fs && { free: fs.bavail * fs.bsize, total: fs.blocks * fs.bsize };
  if (disk && disk.free < MIN_FREE_BYTES) problems.push({ id: 'disk', message: `The disk is almost full: ${(disk.free / 1024 ** 3).toFixed(1)} GB left` });

  return {
    ok: problems.length === 0,
    version: config.version ?? 'dev',
    problems,
    last_backup: lastGood ? { at: lastGood.at.toISOString(), file: lastGood.file, bytes: Number(lastGood.bytes) } : null,
    disk,
    alerts: alertUrl !== null,
  };
}

export type Log = (line: Record<string, unknown>) => void;

/** Slack, Mattermost and Google Chat take {text}; so does Discord at its /slack address. */
export async function sendAlert(url: string, text: string): Promise<void> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`the alert address answered ${res.status}`);
}

/**
 * Tells the operator once when a problem starts and once when it is over. The table `problem`
 * remembers what was told, so a restart or a second API instance does not tell it again.
 */
export async function reportProblems(db: Db, config: Config, name: string, log: Log, health?: Health): Promise<void> {
  const { problems } = health ?? (await checkHealth(db, config));
  const ids = problems.map((p) => p.id);
  await db.withView(NO_VIEW, async (tx) => {
    const started: Problem[] = [];
    for (const p of problems) {
      const [row] = await tx`insert into problem (id, message) values (${p.id}, ${p.message}) on conflict (id) do nothing returning id`;
      if (row) started.push(p);
    }
    const over = await tx<Problem[]>`delete from problem where not (id = any(${ids}::text[])) returning id, message`;
    for (const p of started) log({ at: new Date().toISOString(), level: 'error', msg: 'problem', problem: p.id, detail: p.message });
    for (const p of over) log({ at: new Date().toISOString(), level: 'info', msg: 'problem over', problem: p.id });
    const alertUrl = config.watch?.alertUrl;
    if (!alertUrl || started.length + over.length === 0) return;
    const lines = [...started.map((p) => p.message), ...over.map((p) => `Fixed: ${p.message}`)];
    // A failed send rolls the table back, so the next check tries again.
    await sendAlert(alertUrl, `${name} (${config.origins[0]})\n${lines.join('\n')}`);
  });
}

export function watchHealth(deps: { db: Db; config: Config; name: () => Promise<string>; log: Log }, everyMs = 5 * 60_000): () => void {
  let busy = false;
  let pruned = 0;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      await reportProblems(deps.db, deps.config, await deps.name(), deps.log);
      if (Date.now() - pruned > 24 * HOUR_MS) {
        await deps.db.withView(NO_VIEW, (tx) => tx`select prune_security_log(${deps.config.logDays ?? 400})`);
        pruned = Date.now();
      }
    } catch (err) {
      deps.log({ at: new Date().toISOString(), level: 'error', msg: 'health check failed', error: err instanceof Error ? err.message : String(err) });
    } finally {
      busy = false;
    }
  };
  const timer = setInterval(() => void tick(), everyMs);
  timer.unref();
  return () => clearInterval(timer);
}
