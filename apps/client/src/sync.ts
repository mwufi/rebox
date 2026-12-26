/** Brings a server in line with a plan. Sends only what changed since the server last said yes. */
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { ApiError, type Api } from './api.js';
import { readJson, stateDir, writePrivate } from './files.js';
import type { Entry, Kind, Visibility } from './plan.js';

/** Below the server's limits of 500 entries, 2,000 facts and 2 MB. */
const MAX_ENTRIES = 400;
const MAX_FACTS = 1800;
const MAX_BYTES = 1_500_000;

/** What the server holds, by `<kind> <key>`. */
type Held = Record<string, { v: Visibility; h: string }>;

export interface Outcome {
  sent: number;
  removed: number;
  /** Entries the server refused, with its reason. They are not sent again until they change. */
  refused: { entry: string; reason: string }[];
}

const idOf = (e: { kind: Kind; key: string }) => `${e.kind} ${e.key}`;
const facts = (e: Entry) =>
  Object.values(e.fields).reduce<number>((n, v) => n + (Array.isArray(v) ? Math.max(1, v.length) : 1), 0) + Object.values(e.links).reduce((n, l) => n + Math.max(1, l.length), 0);

function* batches<T>(items: readonly T[], sizeOf: (item: T) => { facts: number; bytes: number }): Generator<T[]> {
  let batch: T[] = [];
  let [f, b] = [0, 0];
  for (const item of items) {
    const size = sizeOf(item);
    if (batch.length && (batch.length === MAX_ENTRIES || f + size.facts > MAX_FACTS || b + size.bytes > MAX_BYTES)) {
      yield batch;
      batch = [];
      [f, b] = [0, 0];
    }
    batch.push(item);
    f += size.facts;
    b += size.bytes;
  }
  if (batch.length) yield batch;
}

export class Mirror {
  private readonly path: string;
  private readonly held: Held;
  private readonly refused = new Map<string, string>();

  /** `who` is the server's own id and the account, so that two graphs are never mixed up. */
  constructor(
    private readonly api: Api,
    who: string,
  ) {
    this.path = join(stateDir(), `server-${createHash('sha256').update(who).digest('hex').slice(0, 16)}.json`);
    this.held = readJson<Held>(this.path) ?? {};
  }

  get size(): number {
    return Object.keys(this.held).length;
  }

  async bring(entries: readonly Entry[]): Promise<Outcome> {
    const outcome: Outcome = { sent: 0, removed: 0, refused: [] };
    const want = new Map(entries.map((e) => [idOf(e), e]));

    // What fewer people should see comes first, so that nothing that fails later keeps it shared.
    for (const v of ['team', 'me'] as const) {
      const gone = Object.entries(this.held).flatMap(([id, h]) => {
        if (h.v !== v || want.has(id)) return [];
        const space = id.indexOf(' ');
        return [{ kind: id.slice(0, space) as Kind, key: id.slice(space + 1) }];
      });
      for (const batch of batches(gone, () => ({ facts: 1, bytes: 600 }))) {
        await this.api.sync(v, [], batch);
        for (const r of batch) delete this.held[idOf(r)];
        outcome.removed += batch.length;
        this.save();
      }
    }
    // The server moves an entry in one step. Links to what it has not heard of yet follow below.
    const known = new Set(Object.keys(this.held));
    const withdrawn = entries
      .filter((e) => e.visibility === 'me' && this.held[idOf(e)]?.v === 'team')
      .map((e) => ({ entry: { ...e, links: Object.fromEntries(Object.entries(e.links).map(([p, links]) => [p, links.filter((l) => known.has(idOf(l)))])) }, h: '' }));
    await this.push('me', withdrawn, outcome);

    // A link to an entry that moved has to be sent again, so where its target is counts as part of an entry.
    const hash = (e: Entry) =>
      createHash('sha256')
        .update(JSON.stringify([e.visibility, e.fields, Object.entries(e.links).map(([p, links]) => [p, links.map((l) => [l, want.get(idOf(l))?.visibility])])]))
        .digest('hex')
        .slice(0, 24);
    const changed = entries
      .map((entry) => ({ entry, h: hash(entry) }))
      .filter(({ entry, h }) => this.held[idOf(entry)]?.h !== h && this.refused.get(idOf(entry)) !== h);

    for (const v of ['team', 'me'] as const) {
      outcome.sent += await this.push(v, changed.filter((c) => c.entry.visibility === v), outcome);
    }
    return outcome;
  }

  private async push(v: Visibility, queue: { entry: Entry; h: string }[], outcome: Outcome): Promise<number> {
    let sent = 0;
    for (const batch of batches(queue, ({ entry }) => ({ facts: facts(entry), bytes: Buffer.byteLength(JSON.stringify(entry)) }))) {
      const accepted = await this.send(v, batch, outcome);
      for (const { entry, h } of accepted) this.held[idOf(entry)] = { v, h };
      sent += accepted.length;
      this.save();
    }
    return sent;
  }

  /** Sends a batch. When the server names entries it cannot take, the others go without them. */
  private async send(v: Visibility, batch: { entry: Entry; h: string }[], outcome: Outcome): Promise<{ entry: Entry; h: string }[]> {
    let rest = batch;
    while (rest.length) {
      try {
        await this.api.sync(v, rest.map((r) => r.entry));
        return rest;
      } catch (err) {
        if (!(err instanceof ApiError) || err.status !== 400) throw err;
        const details = Array.isArray(err.body.details) ? (err.body.details as { index?: unknown; message?: unknown }[]) : [];
        const bad = new Map(details.filter((d) => typeof d.index === 'number' && rest[d.index]).map((d) => [d.index as number, String(d.message)]));
        if (!bad.size) throw err;
        for (const [index, reason] of bad) {
          const { entry, h } = rest[index]!;
          this.refused.set(idOf(entry), h);
          outcome.refused.push({ entry: idOf(entry), reason });
        }
        rest = rest.filter((_, i) => !bad.has(i));
      }
    }
    return [];
  }

  private save(): void {
    writePrivate(this.path, JSON.stringify(this.held));
  }
}
