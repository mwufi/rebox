/** GET /v0/live: what changes, as server-sent events (docs/PROTOCOL.md, "Follow"). */
import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import { callerAddress } from '../address.js';
import type { AppEnv, RouteDeps } from '../app.js';
import { authenticate, isMember, readView, type Principal } from '../auth.js';
import { ApiError, badRequest } from '../errors.js';
import { changesAfter, parsePlace, placeText, startAt } from '../live.js';

export const LIVE_PATH = '/v0/live';
const PING_MS = 15_000;
const MOST = { account: 20, address: 10 };

export function liveRoutes(deps: RouteDeps) {
  const { config, db, live, settings } = deps;
  const app = new Hono<AppEnv>();
  const open = new Map<string, number>();

  app.get(LIVE_PATH, async (c) => {
    const p = c.get('principal');
    const given = c.req.query('after') || c.req.header('last-event-id');
    const from = given ? parsePlace(given) : null;
    if (given && !from) throw badRequest('after: must be a cursor this stream gave');
    const account = p.viewer ?? p.seenBy ?? p.workerId ?? (p.role === 'anonymous' ? null : p.role);
    const who = account ?? `address ${callerAddress(c, config.trustProxy) ?? 'unknown'}`;
    const [mine, most] = [open.get(who) ?? 0, account ? MOST.account : MOST.address];
    if (mine >= most) throw new ApiError(429, 'rate_limited', `at most ${most} streams at once`, undefined, { retry_after: PING_MS / 1000 });
    open.set(who, mine + 1);
    const leave = () => {
      const left = (open.get(who) ?? 1) - 1;
      if (left > 0) open.set(who, left);
      else open.delete(who);
    };
    const start = await db.withView(await readView(db, p), (tx) => startAt(tx, from)).catch((err: unknown) => {
      leave();
      throw err;
    });

    /** Who the caller is now: a role, a key or the graph's own door can close while the stream is open. */
    const still = async (): Promise<Principal | null> => {
      try {
        const now = await authenticate(config, { authorization: c.req.header('authorization'), viewer: c.req.header('x-rebox-viewer'), see: c.req.header('x-rebox-see') }, db, true);
        return isMember(now) || (await settings.get()).access !== 'private' ? now : null;
      } catch (err) {
        if (err instanceof ApiError) return null;
        throw err;
      }
    };

    // Nothing in between may keep it, pack it or hold it back.
    c.header('x-accel-buffering', 'no');
    const res = streamSSE(c, async (stream) => {
      const over = new AbortController();
      stream.onAbort(() => over.abort());
      let place = start.place;
      const send = (event: string, data: object, id?: string) => stream.writeSSE({ event, data: JSON.stringify(data), ...(id ? { id } : {}) });
      try {
        await send(start.reset ? 'reset' : 'ready', { cursor: placeText(place) }, placeText(place));
        let news = from !== null && !start.reset;
        while (!over.signal.aborted) {
          const now = await still();
          if (!now) return void (await send('bye', { reason: 'signed_out' }));
          if (news) {
            const view = await readView(db, now);
            for (let more = true; more && !over.signal.aborted; ) {
              const next = await db.withView(view, (tx) => changesAfter(tx, place));
              ({ place, more } = next);
              if (next.changes.length) await send('changes', { changes: next.changes, cursor: placeText(place) }, placeText(place));
            }
          } else await stream.write(': ping\n\n');
          news = await live.next(PING_MS, over.signal);
          if (live.stopped) return void (await send('bye', { reason: 'restart' }));
        }
      } finally {
        leave();
      }
    }, async (err) => {
      // The client comes back with its last cursor.
      process.stderr.write(`live: ${String(err)}\n`);
    });
    res.headers.set('cache-control', 'no-store, no-transform');
    return res;
  });

  return app;
}
