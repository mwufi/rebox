/** Follows the graph as it changes (docs/PROTOCOL.md, "Follow"), and keeps what is on the page up to date. */
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { ApiError, type Change, type Client } from '../api';
import { clearCache, useApi } from './hooks';
import { useSession } from './session';

/** 'off' = this server cannot be followed, or not by this reader. */
export type LiveState = 'on' | 'connecting' | 'off';

/** The server says something every 15 seconds. */
const SILENCE = 40_000;
const FIRST_WAIT = 1000;
const LONGEST_WAIT = 30_000;
/** A page nobody looks at stops listening after a while, and catches up when it is looked at again. */
const HIDDEN = 60_000;
/** After this long it is less work to read the page again than to catch up. */
const TOO_LONG = 30 * 60_000;

export interface ServerEvent {
  event: string;
  data: string;
}

/** Takes server-sent events out of text that arrives in pieces. Comments count as nothing. */
export function eventReader(tell: (e: ServerEvent) => void) {
  let rest = '';
  return (text: string) => {
    const blocks = (rest + text).split(/\r?\n\r?\n/);
    rest = blocks.pop()!;
    for (const block of blocks) {
      let event = 'message';
      const data: string[] = [];
      for (const line of block.split(/\r?\n/)) {
        const m = /^(event|data): ?(.*)$/.exec(line);
        if (m?.[1] === 'event') event = m[2]!;
        else if (m) data.push(m[2]!);
      }
      if (data.length) tell({ event, data: data.join('\n') });
    }
  };
}

/** Runs `fn` soon after it is asked for: at least `least` ms apart, and up to `most` while asking goes on and on. */
export function paced(fn: () => void, least: number, most = least) {
  let gap = least;
  let last = -Infinity;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const run = () => {
    const now = Date.now();
    gap = now - last < gap * 2 ? Math.min(most, gap * 1.5) : least;
    last = now;
    timer = undefined;
    fn();
  };
  return {
    ask() {
      timer ??= setTimeout(run, Math.max(150, last + gap - Date.now()));
    },
    stop: () => clearTimeout(timer),
  };
}

interface Told {
  changes: (changes: Change[]) => void;
  /** What was read before may be out of date in ways nobody can list. */
  reset: () => void;
  state: (state: LiveState) => void;
}

/** Keeps one stream open, through lost connections and hidden tabs. Returns how to stop. */
export function follow(client: Pick<Client, 'live'>, told: Told): () => void {
  let over = false;
  let cursor: string | null = null;
  let current: AbortController | undefined;
  let hiddenAt: number | null = null;
  let parked = false;
  let resume: (() => void) | undefined;
  let parkTimer: ReturnType<typeof setTimeout> | undefined;

  const look = () => {
    clearTimeout(parkTimer);
    if (document.visibilityState === 'hidden') {
      hiddenAt ??= Date.now();
      parkTimer = setTimeout(() => {
        parked = true;
        current?.abort();
      }, HIDDEN);
      return;
    }
    if (parked && hiddenAt !== null && Date.now() - hiddenAt > TOO_LONG) {
      cursor = null;
      told.reset();
    }
    hiddenAt = null;
    parked = false;
    resume?.();
  };
  document.addEventListener('visibilitychange', look);

  /** Waits, or less when the tab is looked at again. */
  const pause = (ms: number | null) =>
    new Promise<void>((resolve) => {
      const timer = ms === null ? undefined : setTimeout(done, ms);
      function done() {
        clearTimeout(timer);
        resume = undefined;
        resolve();
      }
      resume = done;
    });

  const hear = ({ event, data }: ServerEvent) => {
    const said = JSON.parse(data) as { cursor?: string; changes?: Change[] };
    if (said.cursor) cursor = said.cursor;
    if (event === 'reset') told.reset();
    if (event === 'ready' || event === 'reset') told.state('on');
    if (event === 'changes' && said.changes?.length) told.changes(said.changes);
  };

  void (async () => {
    let wait = FIRST_WAIT;
    while (!over) {
      if (parked) await pause(null);
      if (over) return;
      const ctl = (current = new AbortController());
      let silence: ReturnType<typeof setTimeout> | undefined;
      const alive = () => {
        clearTimeout(silence);
        silence = setTimeout(() => ctl.abort(), SILENCE);
      };
      try {
        alive();
        const res = await client.live(cursor, { signal: ctl.signal });
        if (!res.body) return told.state('off');
        const reader = res.body.getReader();
        ctl.signal.addEventListener('abort', () => void reader.cancel().catch(() => {}));
        const text = new TextDecoder();
        const read = eventReader(hear);
        for (;;) {
          const { done, value } = await reader.read();
          if (done || over) break;
          alive();
          wait = FIRST_WAIT;
          read(text.decode(value, { stream: true }));
        }
      } catch (err) {
        if (over) return;
        // Refused, or a server from before there was anything to follow. Anything else may pass.
        if (err instanceof ApiError && err.status >= 400 && err.status < 500 && err.status !== 408 && err.status !== 429) return told.state('off');
      } finally {
        clearTimeout(silence);
        ctl.abort();
      }
      if (over) return;
      told.state('connecting');
      if (parked) continue;
      await pause(wait * (0.75 + Math.random() / 2));
      wait = Math.min(LONGEST_WAIT, wait * 2);
    }
  })();

  return () => {
    over = true;
    clearTimeout(parkTimer);
    document.removeEventListener('visibilitychange', look);
    current?.abort();
    resume?.();
  };
}

const listeners = new Set<(changes: Change[] | null) => void>();
const watchers = new Set<() => void>();
let state: LiveState = 'connecting';
const setState = (next: LiveState) => {
  if (state === next) return;
  state = next;
  for (const w of [...watchers]) w();
};

/** Whether the page is following the graph now. */
export const useLiveState = (): LiveState =>
  useSyncExternalStore(
    (w) => {
      watchers.add(w);
      return () => void watchers.delete(w);
    },
    () => state,
  );

/**
 * Runs `fn` with what changed for this reader, at most about once a second, and `lost` when changes
 * were missed and everything has to be read again. What useAsync reads is read again without it.
 */
export function useLive(fn: (changes: Change[]) => void, lost?: () => void) {
  const latest = useRef({ fn, lost });
  latest.current = { fn, lost };
  useEffect(() => {
    const tell = (changes: Change[] | null) => (changes ? latest.current.fn(changes) : latest.current.lost?.());
    listeners.add(tell);
    return () => void listeners.delete(tell);
  }, []);
}

/** The kind an id was made for: `rbx:person:…`, `local:project:…`. */
export const kindOfId = (id: string) => id.split(':')[1];

/** Follows the open graph for as long as it is on screen. One of these is enough for the whole app. */
export function LiveUpdates() {
  const client = useApi();
  const session = useSession();
  const now = useRef(session);
  now.current = session;
  const readable = !!session.card && !session.problem;
  useEffect(() => {
    if (!readable) return;
    let waiting: Change[] = [];
    const asked = new Set<string>();
    const tell = paced(() => {
      const changes = waiting;
      waiting = [];
      if (changes.length) for (const l of [...listeners]) l(changes);
    }, 1000);
    // Reading a page again costs more than hearing of a change, so on a busy graph it happens less often.
    const page = paced(clearCache, 1000, 10_000);
    const stop = follow(client, {
      changes(changes) {
        waiting.push(...changes);
        tell.ask();
        page.ask();
        // A kind this page has never heard of was just declared: the server card names it.
        const known = now.current.card?.kinds ?? [];
        const fresh = changes.map((c) => c.subject && kindOfId(c.subject)).filter((k): k is string => !!k && !known.includes(k) && !asked.has(k));
        if (!fresh.length) return;
        for (const k of fresh) asked.add(k);
        now.current.refresh();
      },
      reset() {
        waiting = [];
        for (const l of [...listeners]) l(null);
        page.ask();
      },
      state: setState,
    });
    return () => {
      stop();
      tell.stop();
      page.stop();
      setState('connecting');
    };
  }, [client, readable]);
  return null;
}
