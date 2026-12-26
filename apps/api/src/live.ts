/**
 * The change feed as it happens (docs/PROTOCOL.md, "Follow"). While anyone is listening, one small
 * query a second says whether something may be new, and each listener then reads what it may see.
 *
 * A place in the feed is (tx, seq), read up to the oldest transaction still running (migration 0100):
 * nothing can appear before that any more, so a reader that goes on from there misses nothing.
 */
import type { Db, Tx } from './db.js';
import { NO_VIEW } from './db.js';

export interface Place {
  tx: string;
  seq: string;
}
export const placeText = (p: Place) => `${p.tx}.${p.seq}`;
export function parsePlace(text: string): Place | null {
  const m = /^(\d{1,20})\.(\d{1,19})$/.exec(text);
  return m && BigInt(m[1]!) < 2n ** 64n && BigInt(m[2]!) < 2n ** 63n ? { tx: m[1]!, seq: m[2]! } : null;
}

export interface LiveChange {
  seq: number;
  op: string;
  layer_id: string | null;
  subject: string | null;
  predicate: string | null;
  object_id: string | null;
  at: string;
}

export const PAGE = 500;

/** Where the feed ends now, and whether `from` can be a place in it: one from another database lies ahead. */
export async function startAt(tx: Tx, from: Place | null): Promise<{ place: Place; reset: boolean }> {
  const [now] = await tx<{ settled: string; ahead: boolean }[]>`
    select pg_snapshot_xmin(s)::text as settled, coalesce(${from?.tx ?? null}::text::xid8 > pg_snapshot_xmax(s), false) as ahead from pg_current_snapshot() s`;
  // Inclusive of nothing: seq starts at 1, so 0 stands before everything `settled` will write.
  const end = { tx: now!.settled, seq: '0' };
  return from && !now!.ahead ? { place: from, reset: false } : { place: end, reset: from !== null };
}

/** The next changes after `from` that the transaction's view may see, and where to go on from. */
export async function changesAfter(tx: Tx, from: Place): Promise<{ changes: LiveChange[]; place: Place; more: boolean }> {
  const [now] = await tx<{ settled: string }[]>`select pg_snapshot_xmin(pg_current_snapshot())::text as settled`;
  const rows = await tx<{ tx: string; seq: string; op: string; layer_id: string | null; subject: string | null; predicate: string | null; object_id: string | null; at: Date }[]>`
    select ch.tx::text as tx, ch.seq::text as seq, ch.op, ch.layer_id, ch.subject, ch.predicate, ch.object_id, ch.at
    from change ch
    where ch.tx is not null and (ch.tx, ch.seq) > (${from.tx}::text::xid8, ${from.seq}::bigint) and ch.tx < ${now!.settled}::text::xid8
      and (ch.layer_id is null or ch.layer_id = any ((select rebox_visible())::text[]))
    order by ch.tx, ch.seq limit ${PAGE}`;
  const more = rows.length === PAGE;
  const last = rows.at(-1);
  const end = BigInt(now!.settled) > BigInt(from.tx) ? { tx: now!.settled, seq: '0' } : from;
  return {
    changes: rows.map(({ tx: _, ...r }) => ({ ...r, seq: Number(r.seq), at: r.at.toISOString() })),
    place: more ? { tx: last!.tx, seq: last!.seq } : end,
    more,
  };
}

/**
 * Whether anything the transaction's view may see happened after `from` that could change what a monitor
 * of this list and relationship finds. It counts what is saved already, also while an older transaction
 * holds the feed back; the place to go on from is still where the feed has settled.
 */
export async function concerns(tx: Tx, from: Place, list: string, predicate: string): Promise<boolean> {
  const [row] = await tx<{ news: boolean }[]>`
    select exists (
      select 1 from change ch
      where ch.tx is not null and (ch.tx, ch.seq) > (${from.tx}::text::xid8, ${from.seq}::bigint)
        and (ch.layer_id is null or ch.layer_id = any ((select rebox_visible())::text[]))
        and (ch.op in ('merge', 'split') or ch.subject = ${list} or ch.predicate in (${predicate}, 'includes'))
    ) as news`;
  return row!.news;
}

export interface Live {
  /** Resolves true when there may be something new, or false after `ms`, when `signal` aborts or the server stops. */
  next(ms: number, signal: AbortSignal): Promise<boolean>;
  readonly stopped: boolean;
  stop(): void;
}

export function createLive(db: Db, everyMs = 1000): Live {
  const waiting = new Set<(news: boolean) => void>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  let seen: string | null = null;
  /** News is told until every transaction that may have caused it is over. Null: nothing is pending; -1: not known yet. */
  let until: bigint | null = null;

  const wake = (news: boolean) => {
    for (const w of [...waiting]) w(news);
  };
  async function look() {
    timer = null;
    try {
      const [now] = await db.withView(NO_VIEW, (tx) => tx<{ seq: string; low: string; high: string }[]>`
        select (select last_value from change_seq_seq)::text as seq, pg_snapshot_xmin(s)::text as low, pg_snapshot_xmax(s)::text as high from pg_current_snapshot() s`);
      const moved = now!.seq !== seen;
      seen = now!.seq;
      // The number may move just after this snapshot was taken, so the end is taken from the one after it.
      if (moved) until = -1n;
      else if (until === -1n) until = BigInt(now!.high);
      if (until !== null) {
        if (until >= 0n && BigInt(now!.low) >= until) until = null;
        wake(true);
      }
    } catch {
      // The database is away for a moment; the next look finds out.
    }
    plan();
  }
  function plan() {
    if (stopped || timer || waiting.size === 0) return;
    timer = setTimeout(() => void look(), everyMs);
    timer.unref();
  }

  return {
    next(ms, signal) {
      if (stopped || signal.aborted) return Promise.resolve(false);
      return new Promise((resolve) => {
        const done = (news: boolean) => {
          clearTimeout(limit);
          signal.removeEventListener('abort', quit);
          waiting.delete(done);
          resolve(news);
        };
        const quit = () => done(false);
        const limit = setTimeout(quit, ms);
        signal.addEventListener('abort', quit);
        waiting.add(done);
        plan();
      });
    },
    get stopped() {
      return stopped;
    },
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      wake(false);
    },
  };
}
