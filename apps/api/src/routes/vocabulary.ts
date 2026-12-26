/** Vocabulary admin (CONTRACTS §7): a server defines and names its own kinds and predicates. */
import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv, RouteDeps } from '../app.js';
import { requireCan } from '../auth.js';
import { NO_VIEW } from '../db.js';
import { badRequest, conflict, validation, type ErrorDetail } from '../errors.js';
import { isNormalizerName } from '../normalize.js';
import { FORMATS, type Format } from '../vocab.js';

const MAX_PREDICATES = 200;
/** What every kind of entry can say about itself, where the graph has the field. */
export const SHARED = ['name', 'description', 'website', 'avatar', 'related_to'];
/** Kinds people keep for themselves. */
export const OWN = ['list', 'graph', 'view'];
const kind = z.string().regex(/^[a-z]+$/, 'must match [a-z]+');
const meta = z
  .object({
    label: z.string().min(1).max(100).optional(),
    inverse: z.string().trim().min(1).max(100).optional(),
    value_type: z.enum(['text', 'url', 'date', 'int', 'number', 'bool', 'json']).optional(),
    identity: z.boolean().optional(),
    normalize: z.string().refine(isNormalizerName, 'must be a normalizer name (qid, handle, domain, url, email, exact)').optional(),
    filterable: z.boolean().optional(),
    private: z.boolean().optional(),
    format: z.enum(FORMATS).optional(),
    currency: z.string().regex(/^[A-Z]{3}$/, 'must be a code such as USD').optional(),
    options: z.array(z.string().trim().min(1).max(100)).min(1).max(200).optional(),
    hidden: z.boolean().optional(),
    timeline: z.boolean().optional(),
    props: z.record(z.string().regex(/^[a-z][a-z0-9_]*$/), z.string().max(30)).optional(),
  })
  .strict();
/** What this version knows to say about a field. */
export const META = Object.keys(meta.shape);
const NUMBERS = ['int', 'number'];
const FORMATTED: Record<Format, string[]> = { percent: NUMBERS, rating: NUMBERS, currency: NUMBERS, email: ['text'], phone: ['text'] };
export const predicate = z
  .object({
    id: z.string().regex(/^[a-z][a-z0-9_]{0,62}$/, 'must match [a-z][a-z0-9_]*'),
    subject_kinds: z.array(kind).min(1).max(30),
    object_kind: z.union([kind, z.literal('*')]).nullish(),
    cardinality: z.enum(['one', 'many']),
    meta: meta.nullish(),
  })
  .strict()
  .refine((p) => !p.meta?.identity || p.object_kind == null, 'an identity predicate must be an attribute')
  .refine((p) => !p.meta?.identity || p.meta.normalize !== undefined, 'an identity predicate needs meta.normalize')
  .refine((p) => !p.meta?.options || (p.object_kind == null && (p.meta.value_type ?? 'text') === 'text'), 'only a text attribute can be one of a list')
  .refine((p) => !p.meta?.inverse || p.object_kind != null, 'only a link has a name on the other side')
  .refine((p) => !p.meta?.format || (p.object_kind == null && !p.meta.options && FORMATTED[p.meta.format].includes(p.meta.value_type ?? 'text')), 'meta.format does not fit this value_type')
  .refine((p) => (p.meta?.format === 'currency') === (p.meta?.currency !== undefined), 'meta.format currency and meta.currency go together');
const body = z.object({ predicates: z.array(z.unknown()).min(1).max(MAX_PREDICATES) }).strict();

const title = z.string().trim().min(1).max(60);
export const kindBody = z.object({ id: kind.max(40), one: title, many: title, hidden: z.boolean().default(false) }).strict();

export type PredicateIn = z.infer<typeof predicate>;

function parseBody(raw: unknown): PredicateIn[] {
  const parsed = body.safeParse(raw);
  if (!parsed.success) throw badRequest(parsed.error.issues.map((i) => i.message).join('; '));
  return parsePredicates(parsed.data.predicates);
}

export function parsePredicates(items: unknown[]): PredicateIn[] {
  const details: ErrorDetail[] = [];
  const out: PredicateIn[] = [];
  const seen = new Set<string>();
  items.forEach((item, index) => {
    const r = predicate.safeParse(item);
    if (!r.success) {
      details.push({ index, message: r.error.issues.map((i) => [i.path.join('.'), i.message].filter(Boolean).join(': ')).join('; ') });
    } else if (seen.has(r.data.id)) {
      details.push({ index, message: `${r.data.id} appears twice` });
    } else {
      seen.add(r.data.id);
      out.push(r.data);
    }
  });
  if (details.length) throw validation(details);
  return out;
}

export function vocabularyRoutes(deps: RouteDeps) {
  const { audit, db, vocab } = deps;
  const app = new Hono<AppEnv>();

  app.post('/v0/admin/predicates', async (c) => {
    requireCan(c.get('principal'), 'vocabulary');
    const items = parseBody(
      await c.req.json().catch(() => {
        throw badRequest('body must be JSON');
      }),
    );
    const result = await db.withView(NO_VIEW, async (tx) => {
      const existing = await tx<{ id: string; object_kind: string | null }[]>`
        select id, object_kind from predicate where id = any(${items.map((p) => p.id)}::text[]) for update`;
      const was = new Map(existing.map((r) => [r.id, r.object_kind]));
      for (const p of items) {
        if (was.has(p.id) && (was.get(p.id) === null) !== (p.object_kind == null)) {
          throw conflict(`${p.id} is ${was.get(p.id) === null ? 'an attribute' : 'an edge'} and cannot become ${p.object_kind == null ? 'an attribute' : 'an edge'}`);
        }
      }
      const rows = items.map((p) => ({
        id: p.id,
        subject_kinds: [...new Set(p.subject_kinds)],
        object_kind: p.object_kind ?? null,
        cardinality: p.cardinality,
        meta: p.meta ?? {},
      }));
      await tx`
        insert into predicate (id, subject_kinds, object_kind, cardinality, meta)
        select x.id, x.subject_kinds, x.object_kind, x.cardinality, x.meta
        from jsonb_to_recordset(${tx.json(rows as never)}::jsonb) as x(
          id text, subject_kinds text[], object_kind text, cardinality text, meta jsonb)
        on conflict (id) do update set subject_kinds = excluded.subject_kinds, object_kind = excluded.object_kind,
                                       cardinality = excluded.cardinality, meta = excluded.meta`;
      await audit.record(tx, c, { action: 'vocabulary.changed', detail: { fields: rows.map((r) => r.id) } });
      return { created: rows.filter((r) => !was.has(r.id)).length, updated: rows.filter((r) => was.has(r.id)).length };
    });
    vocab.invalidate();
    return c.json(result);
  });

  app.post('/v0/admin/kinds', async (c) => {
    requireCan(c.get('principal'), 'vocabulary');
    const r = kindBody.safeParse(await c.req.json().catch(() => null));
    if (!r.success) throw badRequest(r.error.issues.map((i) => [i.path.join('.'), i.message].filter(Boolean).join(': ')).join('; '));
    const k = r.data;
    if (OWN.includes(k.id)) throw conflict(`${k.id} is what people keep for themselves`);
    const { kinds, predicates } = await vocab.get();
    if (!predicates.has('name')) throw conflict('choose a template first');
    await db.withView(NO_VIEW, async (tx) => {
      if (!kinds.has(k.id)) {
        await tx`
          update predicate set subject_kinds = array_append(subject_kinds, ${k.id})
          where id = any(${SHARED}::text[]) and not (subject_kinds && ${[k.id, '*']}::text[])`;
      }
      await tx`
        insert into kind ${tx(k, 'id', 'one', 'many', 'hidden')}
        on conflict (id) do update set one = excluded.one, many = excluded.many, hidden = excluded.hidden`;
      await audit.record(tx, c, { action: 'vocabulary.changed', detail: { kind: k.id } });
    });
    vocab.invalidate();
    return c.json(k, kinds.has(k.id) ? 200 : 201);
  });

  return app;
}
