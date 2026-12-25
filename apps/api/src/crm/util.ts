import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import type { Tx } from '../db.js';
import { badRequest } from '../errors.js';
import type { Space } from './access.js';

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';

/** Random, so an id says nothing about how much is in any space. */
export function newId(): string {
  return Array.from(randomBytes(16), (b) => ALPHABET[b & 31]).join('');
}

export function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const r = schema.safeParse(body);
  if (!r.success) throw badRequest(r.error.issues.map((i) => [i.path.join('.'), i.message].filter(Boolean).join(': ')).join('; '));
  return r.data;
}

export const idParam = z.string().regex(/^[a-z2-7]{16}$/, 'is not a valid id');
export const entityIdParam = z.string().regex(/^(rbx|local):[a-z]+:[a-z0-9-]+$/, 'is not an entry id');
export const accountId = z.string().regex(/^[a-z0-9][a-z0-9_.-]{0,63}$/, 'is not an account id');
/** Names are one line: a line break or control character in one becomes a space. */
export const oneLine = (text: string) => text.replace(/[\s\p{Cc}]+/gu, ' ').trim();
export const label = (max: number) => z.string().transform(oneLine).pipe(z.string().min(1).max(max));

export interface EventInput {
  entity?: string | null;
  card?: string | null;
  verb: string;
  data?: Record<string, unknown>;
}

export async function logEvents(tx: Tx, s: Space, events: EventInput[]): Promise<void> {
  if (events.length === 0) return;
  const rows = events.map((e) => ({ id: newId(), entity_id: e.entity ?? null, card_id: e.card ?? null, verb: e.verb, data: e.data ?? {} }));
  await tx`
    insert into crm_event (id, layer_id, entity_id, card_id, actor, verb, data)
    select x.id, ${s.layer}, x.entity_id, x.card_id, ${s.account}, x.verb, x.data
    from jsonb_to_recordset(${tx.json(rows as never)}::jsonb) as x(id text, entity_id text, card_id text, verb text, data jsonb)`;
}

/** Creates the space's layer and settings row on first use. */
export async function ensureSpace(tx: Tx, s: Space): Promise<void> {
  if (s.id === 'me') {
    await tx`insert into layer (id, scope, owner, source, status) values (${s.layer}, 'user', ${s.account}, 'crm', 'ready') on conflict (id) do nothing`;
  }
  await tx`insert into crm_space (layer_id) values (${s.layer}) on conflict (layer_id) do nothing`;
}
