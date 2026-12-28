/** Asking another Rebox server, which has to prove who it is before it is told anything. */
import { createHash, createPublicKey, randomBytes, verify } from 'node:crypto';
import { request as requestHttp, type IncomingMessage } from 'node:http';
import { request as requestHttps } from 'node:https';
import { z } from 'zod';
import { checkLink, LinkError, publicLookup } from '../connect/fetch.js';
import { proofText } from '../identity.js';

/** Why the other graph cannot be read, in words for an owner of this one. */
export class UpstreamError extends Error {
  constructor(
    message: string,
    readonly status = 0,
    readonly body: Record<string, unknown> = {},
    /** Seconds, when it said how long to wait. */
    readonly wait = 0,
  ) {
    super(message);
  }
}

const MAX_BYTES = 64 * 1024 * 1024;
const ANSWER_MS = 60_000;
/** The stream says something every 15 seconds (docs/PROTOCOL.md). */
const SILENCE_MS = 40_000;

const text = (max: number) => z.string().transform((s) => s.replace(/[\s\p{Cc}]+/gu, ' ').trim().slice(0, max));
const cardShape = z.object({
  rebox: z.literal('v0'),
  /** How it hands out its copy (COPY_FORMAT in copy.ts); a graph from before that was said does not say. */
  copy: z.number().int().min(1).max(1_000_000).default(1),
  id: z.string().regex(/^rbxs_[0-9a-f]{20}$/),
  key: z.string().max(500),
  name: text(100),
  access: z.enum(['public', 'private']),
  licence: text(300).nullish(),
  kinds: z.array(z.string().regex(/^[a-z]{1,40}$/)).max(500),
  kind_names: z.record(z.string(), z.object({ one: text(60), many: text(60) })).default({}),
  you: z.object({ role: z.string(), can: z.object({ suggest: z.boolean(), publish: z.boolean() }).partial().default({}), name: text(100).nullish(), id: z.string().optional() }),
});
export type Card = z.infer<typeof cardShape>;

const entityId = z.string().max(300).regex(/^rbx:[a-z]+:[a-z0-9-]+$/);
const entryShape = z.object({
  id: entityId,
  merged_into: entityId.optional(),
  facts: z.array(
    z.object({ predicate: z.string().max(100), object: z.string().max(300).optional(), value: z.unknown(), from: z.string().optional(), to: z.string().optional(), evidence: z.array(z.unknown()).max(20).optional() }),
  ),
  known_as: z.array(z.object({ predicate: z.string().max(100), value: z.unknown(), graph: z.string().max(100) })).max(1000).optional(),
});
export type Entry = z.infer<typeof entryShape>;
const pageShape = z.object({ entries: z.array(entryShape), next: entityId.nullable() });
const someShape = z.object({ entries: z.array(entryShape), gone: z.array(z.string()), rest: z.array(z.string()) });
const changesShape = z.object({ cursor: z.string().max(100), changes: z.array(z.object({ op: z.string(), subject: z.string().nullable(), object_id: z.string().nullable() })) });

export type LiveEvent = { event: 'ready' | 'reset'; cursor: string } | { event: 'changes'; cursor: string; changes: z.infer<typeof changesShape>['changes'] } | { event: 'ping' | 'bye' };

export interface Remote {
  readonly origin: string;
  /** Its card, once it has proved to be `pinned` (or, the first time, whoever it says it is). */
  card(pinned?: { id: string; key: string }, key?: string): Promise<Card>;
  predicates(): Promise<unknown[]>;
  page(after: string): Promise<z.infer<typeof pageShape>>;
  entries(ids: readonly string[]): Promise<z.infer<typeof someShape>>;
  live(after: string | null, signal: AbortSignal): AsyncGenerator<LiveEvent>;
  /** Anything else, with a key of ours. */
  ask(method: 'GET' | 'POST', path: string, body: unknown, key: string): Promise<unknown>;
}

/** The address of a graph as a person types it: the page they have open there will do. `local`: development, where it may be this machine. */
export function originOf(typed: string, local: boolean): string {
  const link = typed.trim();
  try {
    return checkLink(/^[a-z]+:\/\//i.test(link) ? link : `https://${link}`, local).origin;
  } catch (err) {
    throw err instanceof LinkError ? new UpstreamError(err.message.replace('link', 'address')) : err;
  }
}

export function remoteAt(origin: string, local: boolean): Remote {
  const host = new URL(origin).host;

  function open(method: string, path: string, body: unknown, key: string | undefined, signal: AbortSignal, accept = 'application/json'): Promise<IncomingMessage> {
    const url = checkLink(`${origin}${path}`, local);
    const sent = body === undefined ? null : JSON.stringify(body);
    return new Promise((resolve, reject) => {
      const req = (url.protocol === 'http:' ? requestHttp : requestHttps)(
        url,
        {
          method,
          signal,
          headers: {
            'user-agent': 'Rebox',
            accept,
            'accept-encoding': 'identity',
            ...(sent === null ? {} : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(sent) }),
            ...(key ? { authorization: `Bearer ${key}` } : {}),
          },
          ...(local ? {} : { lookup: publicLookup }),
        },
        resolve,
      );
      req.on('error', (err) => reject(explain(err)));
      req.end(sent ?? undefined);
    });
  }
  function explain(err: unknown): Error {
    if (err instanceof UpstreamError) return err;
    if (err instanceof LinkError) return new UpstreamError(err.message.replace('link', 'address'));
    return new UpstreamError((err as Error).name === 'TimeoutError' ? `${host} took too long to answer.` : `Nothing answers at ${host}.`);
  }

  async function read(res: IncomingMessage): Promise<string> {
    const parts: Buffer[] = [];
    let size = 0;
    for await (const part of res as AsyncIterable<Buffer>) {
      size += part.length;
      if (size > MAX_BYTES) throw new UpstreamError(`${host} sent more than fits in one answer.`);
      parts.push(part);
    }
    return Buffer.concat(parts).toString('utf8');
  }
  const refusal = async (res: IncomingMessage): Promise<UpstreamError> => {
    const status = res.statusCode ?? 0;
    const body = json(await read(res)) as Record<string, unknown> | null;
    const said = typeof body?.message === 'string' ? body.message.slice(0, 300) : null;
    return new UpstreamError(said ? `${host} says: ${said}` : `${host} answered with an error (${status}).`, status, body ?? {}, Math.min(Number(res.headers['retry-after']) || 0, 300));
  };

  async function ask(method: string, path: string, body?: unknown, key?: string): Promise<unknown> {
    try {
      const res = await open(method, path, body, key, AbortSignal.timeout(ANSWER_MS));
      if (res.statusCode! >= 300) throw await refusal(res);
      return json(await read(res));
    } catch (err) {
      throw explain(err);
    }
  }
  function shaped<T>(schema: z.ZodType<T>, answer: unknown): T {
    const r = schema.safeParse(answer);
    if (!r.success) throw new UpstreamError(`${host} does not answer as a Rebox graph that can be followed.`);
    return r.data;
  }

  return {
    origin,
    ask,
    async card(pinned, key) {
      const nonce = randomBytes(16).toString('hex');
      let proof: unknown;
      try {
        proof = await ask('GET', `/v0/server/proof?nonce=${nonce}&origin=${encodeURIComponent(origin)}`);
      } catch (err) {
        if ((err as UpstreamError).status === 409) throw new UpstreamError(`${host} does not prove who it is. Its owner has to list this address in REBOX_ORIGINS.`);
        if ((err as UpstreamError).status) throw new UpstreamError(`There is no Rebox graph at ${host}.`);
        throw err;
      }
      const { id, key: publicKey } = checkProof(proof, nonce, origin) ?? {};
      if (!id) throw new UpstreamError(`${host} does not prove who it is.`);
      if (pinned && (pinned.id !== id || pinned.key !== publicKey)) throw new UpstreamError(`Another graph answers at ${host} now, so nothing more is read from it.`);
      const card = shaped(cardShape, await ask('GET', '/v0/server', undefined, key));
      if (card.id !== id) throw new UpstreamError(`${host} does not prove who it is.`);
      if (card.access !== 'public') throw new UpstreamError(`${card.name} is for its members only, so it cannot be followed.`);
      return card;
    },
    predicates: async () => shaped(z.array(z.unknown()).max(5000), await ask('GET', '/v0/predicates')),
    page: async (after) => shaped(pageShape, await ask('GET', `/v0/copy?after=${encodeURIComponent(after)}`)),
    entries: async (ids) => shaped(someShape, await ask('POST', '/v0/copy', { ids })),
    async *live(after, signal) {
      const quiet = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const heard = () => {
        clearTimeout(timer);
        timer = setTimeout(() => quiet.abort(new UpstreamError(`${host} went silent.`)), SILENCE_MS);
      };
      heard();
      try {
        const res = await open('GET', `/v0/live${after ? `?after=${encodeURIComponent(after)}` : ''}`, undefined, undefined, AbortSignal.any([signal, quiet.signal]), 'text/event-stream');
        if (res.statusCode !== 200) throw await refusal(res);
        res.setEncoding('utf8');
        let held = '';
        for await (const part of res as AsyncIterable<string>) {
          heard();
          held += part;
          if (held.length > MAX_BYTES) throw new UpstreamError(`${host} sent more than fits in one answer.`);
          for (let end = held.indexOf('\n\n'); end >= 0; end = held.indexOf('\n\n')) {
            const event = eventOf(held.slice(0, end));
            held = held.slice(end + 2);
            if (event) yield event;
          }
        }
      } catch (err) {
        if (signal.aborted) return;
        throw quiet.signal.aborted ? quiet.signal.reason : explain(err);
      } finally {
        clearTimeout(timer);
        quiet.abort();
      }
    },
  };
}

function eventOf(block: string): LiveEvent | null {
  const lines = block.split('\n');
  const field = (name: string) => lines.filter((l) => l.startsWith(`${name}:`)).map((l) => l.slice(name.length + 1).replace(/^ /, '')).join('\n');
  const event = field('event');
  if (!event) return lines.some((l) => l.startsWith(':')) ? { event: 'ping' } : null;
  if (event === 'bye') return { event };
  const data = json(field('data'));
  if (event === 'ready' || event === 'reset') {
    const r = z.object({ cursor: z.string().max(100) }).safeParse(data);
    return r.success ? { event, cursor: r.data.cursor } : null;
  }
  const r = changesShape.safeParse(data);
  return event === 'changes' && r.success ? { event, ...r.data } : null;
}

function json(textOf: string): unknown {
  try {
    return JSON.parse(textOf);
  } catch {
    return null;
  }
}

/** Who the proof is of, when its signature is right (CONTRACTS §15). */
export function checkProof(proof: unknown, nonce: string, origin: string): { id: string; key: string } | null {
  const r = z.object({ key: z.string().max(500), signature: z.string().max(500) }).safeParse(proof);
  if (!r.success) return null;
  try {
    const der = Buffer.from(r.data.key, 'base64url');
    const key = createPublicKey({ key: der, type: 'spki', format: 'der' });
    if (!verify('sha256', Buffer.from(proofText(nonce, origin)), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(r.data.signature, 'base64url'))) return null;
    return { id: `rbxs_${createHash('sha256').update(der).digest('hex').slice(0, 20)}`, key: r.data.key };
  } catch {
    return null;
  }
}
