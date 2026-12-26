/** What has been changing, as a picture and as a list: the entries that changed last and the links between them. */
import { useEffect, useRef, useState } from 'react';
import { isRedirect, type Change, type Client, type EntityRef } from '../api';
import { spaceOfLayer, type PrivateSpace } from './audience';
import type { GLink, GNode, Graph } from './graph';
import { useApi } from './hooks';
import { OWN_KINDS } from './kinds';
import { useLive } from './live';

/** Entries in the picture; past this the ones that changed longest ago make room. */
export const MOST = 60;
/** Changes read when the page opens. */
const BEFORE = 400;
/** Entries at a time whose links are looked up because nothing said them. */
const LOOKUPS = 12;
/** Links looked up for one entry. */
const PER_ENTRY = 6;
/** Ids asked about at once: they go in the address, which has to stay short. */
const IDS = 50;
const FRESH_MS = 4000;

export type What = 'added' | 'changed' | 'removed' | 'merged' | 'split';

export interface Happening {
  id: string;
  entity: EntityRef;
  at: string;
  what: What;
  /** The fields and links that changed. */
  predicates: string[];
  /** Set when only one private space saw it. */
  space: PrivateSpace | null;
}

interface Linked {
  source: string;
  target: string;
  predicate: string;
}

export interface Activity {
  /** By id, with when each was last touched. */
  entries: ReadonlyMap<string, { entity: EntityRef; at: number }>;
  links: ReadonlyMap<string, Linked>;
  /** Each entry once, the latest first. */
  happenings: Happening[];
}
export const NOTHING: Activity = { entries: new Map(), links: new Map(), happenings: [] };

const linkKey = (l: Linked) => `${l.source}|${l.predicate}|${l.target}`;

/** Says what one entry's changes came to. */
function whatOf(changes: Change[], there: boolean, known: boolean): What {
  if (changes.some((c) => c.op === 'merge')) return 'merged';
  if (changes.some((c) => c.op === 'split')) return 'split';
  if (!there) return 'removed';
  const names = changes.filter((c) => c.predicate === 'name');
  return !known && names.length > 0 && names.every((c) => c.op === 'insert') ? 'added' : 'changed';
}

/**
 * Adds changes to the picture. `refs` holds the entries they speak of as they are now; one that is
 * not there is gone, or was merged into another.
 */
export function absorb(now: Activity, changes: Change[], refs: ReadonlyMap<string, EntityRef>, looked: Linked[] = []): Activity {
  const entries = new Map(now.entries);
  const links = new Map(now.links);
  const bySubject = new Map<string, Change[]>();
  const touch = (id: string, at: number) => {
    const entity = refs.get(id);
    if (!entity) return;
    entries.set(id, { entity, at: Math.max(at, entries.get(id)?.at ?? 0) });
  };
  for (const c of changes) {
    if (!c.subject) continue;
    bySubject.set(c.subject, [...(bySubject.get(c.subject) ?? []), c]);
    touch(c.subject, Date.parse(c.at));
    if (!c.object_id || !c.predicate) continue;
    const link = { source: c.subject, target: c.object_id, predicate: c.predicate };
    if (c.op === 'delete') links.delete(linkKey(link));
    else {
      links.set(linkKey(link), link);
      touch(c.object_id, Date.parse(c.at));
    }
  }
  for (const l of looked) {
    links.set(linkKey(l), l);
    const at = entries.get(l.source)?.at ?? 0;
    if (!entries.has(l.target)) touch(l.target, at);
  }
  const spoken = new Set(changes.flatMap((c) => [c.subject, c.object_id]));
  for (const id of spoken) if (id && !refs.has(id)) entries.delete(id);
  const kept = new Set(
    [...entries]
      .sort((a, b) => b[1].at - a[1].at)
      .slice(0, MOST)
      .map(([id]) => id),
  );
  for (const id of [...entries.keys()]) if (!kept.has(id)) entries.delete(id);
  for (const [key, l] of links) if (!entries.has(l.source) || !entries.has(l.target)) links.delete(key);

  const told: Happening[] = [];
  for (const [id, own] of bySubject) {
    const before = now.happenings.find((h) => h.id === id);
    const entity = refs.get(id) ?? before?.entity ?? now.entries.get(id)?.entity;
    if (!entity || OWN_KINDS.has(entity.kind)) continue;
    const spaces = new Set(own.map((c) => (c.layer_id ? spaceOfLayer(c.layer_id) : null)));
    told.push({
      id,
      entity,
      at: own.reduce((at, c) => (c.at > at ? c.at : at), ''),
      what: whatOf(own, refs.has(id), now.entries.has(id) || before !== undefined),
      predicates: [...new Set(own.flatMap((c) => (c.predicate ? [c.predicate] : [])))],
      space: spaces.size === 1 ? [...spaces][0]! : null,
    });
  }
  const again = new Set(told.map((h) => h.id));
  const happenings = [...told, ...now.happenings.filter((h) => !again.has(h.id))].sort((a, b) => b.at.localeCompare(a.at)).slice(0, MOST);
  return { entries, links, happenings };
}

/** The picture: entries first seen first, so that what is on screen keeps its place. */
export function pictureOf({ entries, links }: Activity): Graph {
  const shown = [...entries].filter(([, e]) => !OWN_KINDS.has(e.entity.kind));
  const there = new Set(shown.map(([id]) => id));
  const ties = new Map<string, GLink>();
  const near = new Map<string, string[]>();
  for (const l of links.values()) {
    if (l.source === l.target || !there.has(l.source) || !there.has(l.target)) continue;
    const id = l.source < l.target ? `${l.source}|${l.target}` : `${l.target}|${l.source}`;
    if (!ties.has(id)) ties.set(id, { id, source: l.source, target: l.target, facts: [] });
    near.set(l.source, [...(near.get(l.source) ?? []), l.target]);
    near.set(l.target, [...(near.get(l.target) ?? []), l.source]);
  }
  const drawn = new Set<string>();
  const nodes: GNode[] = [];
  // Each entry comes right after one it is tied to, which is where it grows from.
  const draw = (id: string, from: string | null) => {
    if (drawn.has(id)) return;
    drawn.add(id);
    nodes.push({ id, entity: entries.get(id)!.entity, from });
    for (const next of near.get(id) ?? []) draw(next, id);
  };
  for (const [id] of shown) draw(id, null);
  return { nodes, links: [...ties.values()], loose: true };
}

/** The entries behind these ids as they are now, by the ids asked for. */
async function readRefs(client: Client, ids: string[], signal: AbortSignal): Promise<Map<string, EntityRef>> {
  const found = new Map<string, EntityRef>();
  for (let i = 0; i < ids.length; i += IDS) for (const e of await client.entities(ids.slice(i, i + IDS), { signal })) found.set(e.id, e);
  return found;
}

/** Follows what changes for this reader. */
export function useActivity() {
  const client = useApi();
  const [activity, set] = useState<Activity | null>(null);
  const [error, setError] = useState<Error>();
  const [fresh, setFresh] = useState<ReadonlySet<string>>(new Set());
  const now = useRef(NOTHING);
  const run = useRef<{ add: (changes: Change[], live: boolean) => void }>();
  const [turn, setTurn] = useState(0);

  useEffect(() => {
    const ctl = new AbortController();
    const { signal } = ctl;
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const pulse = (ids: string[]) => {
      setFresh((s) => new Set([...s, ...ids]));
      const timer = setTimeout(() => {
        timers.delete(timer);
        setFresh((s) => new Set([...s].filter((id) => !ids.includes(id))));
      }, FRESH_MS);
      timers.add(timer);
    };
    const take = async (all: Change[], live: boolean) => {
      // Only the newest can be in the picture. What went before them is not worth asking about.
      const recent: string[] = [];
      const seen = new Set<string>();
      for (const c of [...all].reverse()) {
        if (!c.subject || seen.has(c.subject)) continue;
        seen.add(c.subject);
        if (recent.length < MOST) recent.push(c.subject);
      }
      const wanted = new Set(recent);
      const changes = all.filter((c) => c.subject && wanted.has(c.subject));
      const refs = await readRefs(client, [...new Set(changes.flatMap((c) => [c.subject!, ...(c.object_id ? [c.object_id] : [])]))], signal);
      const said = absorb(now.current, changes, refs);
      const tied = new Set([...said.links.values()].flatMap((l) => [l.source, l.target]));
      const lone = recent.filter((id) => refs.has(id) && !tied.has(id) && !OWN_KINDS.has(refs.get(id)!.kind)).slice(0, LOOKUPS);
      const looked: Linked[] = [];
      await Promise.all(
        lone.map(async (id) => {
          const r = await client.entity(id, { signal }).catch(() => null);
          if (!r || isRedirect(r)) return;
          for (const f of r.facts.filter((x) => x.object && !OWN_KINDS.has(x.object.kind)).slice(0, PER_ENTRY)) {
            refs.set(f.object!.id, f.object!);
            looked.push({ source: id, target: f.object!.id, predicate: f.predicate });
          }
        }),
      );
      if (signal.aborted) return;
      now.current = absorb(now.current, changes, refs, looked);
      set(now.current);
      setError(undefined);
      if (live) pulse(recent.filter((id) => refs.has(id)));
    };
    // One after another, in the order they happened.
    let queue = (async () => {
      const { last_seq } = await client.stats({ signal });
      const { changes } = await client.changes({ after: Math.max(0, last_seq - BEFORE), limit: BEFORE, signal });
      now.current = NOTHING;
      await take(changes, false);
    })().catch((err: Error) => void (signal.aborted || setError(err)));
    run.current = {
      add: (changes, live) => {
        queue = queue.then(() => take(changes, live)).catch((err: Error) => void (signal.aborted || setError(err)));
      },
    };
    return () => {
      ctl.abort();
      for (const t of timers) clearTimeout(t);
      setFresh(new Set());
    };
  }, [client, turn]);

  const again = () => setTurn((n) => n + 1);
  useLive((changes) => run.current?.add(changes, true), again);
  return { activity, fresh, error, again };
}
