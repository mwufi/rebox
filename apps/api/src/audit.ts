/** The security log: sign-ins, refusals, changes to people and settings, and data taken out (CONTRACTS §53). */
import type { Context } from 'hono';
import { matchedRoutes } from 'hono/route';
import type { AppEnv } from './app.js';
import { EXPIRED, type Principal } from './auth.js';
import { callerAddress } from './address.js';
import type { Config } from './config.js';
import { NO_VIEW, type Db, type Tx } from './db.js';
import type { ApiError } from './errors.js';

export const ACTIONS = [
  'sign_in', 'sign_in.refused', 'sign_in.connected', 'sign_out', 'token.refused', 'access.refused',
  'account.made', 'account.changed', 'account.token_made', 'account.token_ended', 'account.link_made', 'invite.made', 'invite.cancelled',
  'settings.changed', 'template.added', 'question_template.installed', 'sample.removed', 'vocabulary.changed', 'alert.tested',
  'bot.made', 'bot.changed', 'bot.token_made',
  'assistant.connected', 'assistant.ended', 'app.connected', 'app.ended',
  'upstream.added', 'upstream.key_changed', 'upstream.removed', 'upstream.sent',
  'entry.removed', 'removal.dismissed', 'removal.lifted', 'removal.kept_out',
  'list.shared', 'list.revoked', 'team.exported', 'team.deleted', 'log.exported', 'people.exported',
] as const;
export type Action = (typeof ACTIONS)[number];

export interface Event {
  action: Action;
  /** Left out: whoever the request came from. */
  actor?: string | null;
  target?: string | null;
  detail?: Record<string, unknown>;
}

type Log = (line: Record<string, unknown>) => void;

/** Who a request came from, in the words the logs use. */
export function actorOf(p: Principal | undefined): string | null {
  if (!p || p.role === 'anonymous') return p?.seenBy ?? null;
  if (p.role === 'user') return p.viewer;
  return p.role === 'worker' ? p.workerId! : p.role;
}

/** {field: [before, after]} of the fields that differ, or null when none do. */
export function changed<T extends object>(before: T, after: T, fields: readonly (keyof T & string)[]): Record<string, [unknown, unknown]> | null {
  const diff = fields.filter((f) => JSON.stringify(before[f]) !== JSON.stringify(after[f])).map((f) => [f, [before[f], after[f]]] as const);
  return diff.length ? Object.fromEntries(diff) as Record<string, [unknown, unknown]> : null;
}

export interface Audit {
  /** Part of the caller's transaction, so that a change and its record are saved together or not at all. */
  record(tx: Tx, c: Context<AppEnv>, event: Event): Promise<void>;
  /** An event with no transaction of its own. */
  note(c: Context<AppEnv>, event: Event): Promise<void>;
  /** A request that was turned away. The first of a kind is written at once, the rest of that minute as one row with a count. */
  refused(c: Context<AppEnv>, err: ApiError): Promise<void>;
}

/** The route as it is declared: the address itself can name a person who is later taken down. */
const routeOf = (c: Context<AppEnv>) => `${c.req.method} ${matchedRoutes(c).findLast((r) => r.method !== 'ALL')?.path ?? 'no such route'}`;

/** What a refusal is called, or null when it is an ordinary mistake in a request. */
function refusal(c: Context<AppEnv>, err: ApiError): Action | null {
  if (c.req.path === '/v0/setup' || c.req.path.startsWith('/v0/auth/')) return err.status === 503 || err.code === 'validation' ? null : 'sign_in.refused';
  if (err.code === EXPIRED) return null;
  if (err.status === 401) return c.req.header('authorization') ? 'token.refused' : null;
  return err.status === 403 ? 'access.refused' : null;
}

/** So that somebody with many addresses cannot fill the disk. */
const MAX_REFUSALS_PER_WINDOW = 500;

export function createAudit(db: Db, config: Config, log: Log, windowMs = 60_000): Audit {
  const waiting = new Map<string, { row: Row; times: number }>();

  interface Row {
    action: Action;
    actor: string | null;
    target: string | null;
    address: string | null;
    request_id: string | null;
    detail: Record<string, unknown>;
  }
  const rowOf = (c: Context<AppEnv>, e: Event): Row => ({
    action: e.action,
    actor: e.actor === undefined ? actorOf(c.get('principal')) : e.actor,
    target: e.target ?? null,
    address: callerAddress(c, config.trustProxy),
    request_id: c.get('requestId') ?? null,
    detail: e.detail ?? {},
  });
  async function insert(tx: Tx, row: Row) {
    await tx`insert into security_log ${tx({ ...row, detail: tx.json(row.detail as never) } as never)}`;
    // The same line in the server's own log, for whoever collects those somewhere this server cannot change.
    log({ at: new Date().toISOString(), level: 'info', msg: 'security', ...row });
  }
  const save = (row: Row) =>
    db.withView(NO_VIEW, (tx) => insert(tx, row)).catch((err: unknown) => {
      log({ at: new Date().toISOString(), level: 'error', msg: 'security log not written', error: String(err), row });
    });

  return {
    record: (tx, c, e) => insert(tx, rowOf(c, e)),
    note: (c, e) => db.withView(NO_VIEW, (tx) => insert(tx, rowOf(c, e))),
    async refused(c, err) {
      const action = refusal(c, err);
      if (!action) return;
      const row = rowOf(c, { action, detail: { reason: err.code, route: routeOf(c) } });
      const key = JSON.stringify([action, row.actor, row.address, err.code]);
      const open = waiting.get(key);
      if (open) {
        open.times++;
        return;
      }
      if (waiting.size >= MAX_REFUSALS_PER_WINDOW) return;
      const entry = { row, times: 0 };
      waiting.set(key, entry);
      setTimeout(() => {
        waiting.delete(key);
        if (entry.times > 0) void save({ ...row, detail: { ...row.detail, times: entry.times } });
      }, windowMs).unref();
      await save(row);
    },
  };
}
