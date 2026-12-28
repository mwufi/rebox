/**
 * Claims writer (CONTRACTS §5, §12): the only write path. Validates the whole batch first, then
 * mints entities and upserts claims in a single transaction scoped to the request layer. Every
 * write names the worker that made it (and optionally its run); claims may carry evidence.
 */
import { z } from 'zod';
import type { Db, Tx, View } from './db.js';
import { isIsoDate, isoToMs } from './dates.js';
import { forbidden, mintPrefix } from './auth.js';
import { claimStates, PEOPLE_WORKER, recordEdits, type ClaimKey, type EditMeta } from './edits.js';
import { ApiError, conflict, validation, type ErrorDetail } from './errors.js';
import { episode } from './fold.js';
import { checkNormalized, isNormalizerName } from './normalize.js';
import { removedClaims } from './removal.js';
import { isEdge, type Predicate, type Vocab, type VocabCache } from './vocab.js';

export const MAX_BATCH = 1000;

export const ENTITY_ID_RE = /^(rbx|local):([a-z]+):[a-z0-9-]+$/;
const LAYER_RE = /^(?:(public|firm)\/([a-z0-9_-]+)|(team|user)\/([a-z0-9_.-]+)\/([a-z0-9_-]+))$/;

const entityId = z.string().regex(ENTITY_ID_RE, 'must match (rbx|local):<kind>:<[a-z0-9-]+>');
const refSchema = z.union([
  z.object({ id: entityId }).strict(),
  z.object({ mint: z.object({ id: entityId, kind: z.string().regex(/^[a-z]+$/) }).strict() }).strict(),
]);
const isoDate = z.string().refine(isIsoDate, 'must be a valid ISO date or timestamp');

/** CONTRACTS §12: `<name>-<kind>-<6 digits>` (the DB check is looser; this is the contract). */
export const WORKER_KINDS = ['connector', 'spider', 'parser', 'enricher', 'external'] as const;
export type WorkerKind = (typeof WORKER_KINDS)[number];
export const WORKER_ID_RE = /^[a-z0-9][a-z0-9-]{0,40}-(connector|spider|parser|enricher|external)-\d{6}$/;
/** Worker kinds whose claims must each carry evidence. */
const EVIDENCE_REQUIRED: ReadonlySet<string> = new Set(['parser', 'enricher', 'external']);
export const MAX_EVIDENCE = 20;

const httpUrl = z
  .string()
  .max(2000)
  .refine((u) => {
    try {
      const p = new URL(u).protocol;
      return p === 'http:' || p === 'https:';
    } catch {
      return false;
    }
  }, 'must be an http(s) URL');
export const evidenceSchema = z
  .object({
    url: httpUrl,
    author: z.string().max(300).nullish(),
    quote: z.string().max(2000).nullish(),
    observed_at: isoDate.nullish(),
  })
  .strict();
export type Evidence = z.infer<typeof evidenceSchema>;

const claimSchema = z
  .object({
    subject: refSchema,
    predicate: z.string().min(1),
    object: refSchema.nullish(),
    value: z.unknown().optional(),
    valid_from: isoDate.nullish(),
    valid_to: isoDate.nullish(),
    retract: z.boolean().optional(),
    source_ref: z.string().min(1).max(1000),
    evidence: z.array(evidenceSchema).max(MAX_EVIDENCE).nullish(),
  })
  .strict();

const bodySchema = z
  .object({
    layer: z.string().regex(LAYER_RE, 'must be public|firm/<source> or team|user/<owner>/<source>'),
    worker: z.string().regex(WORKER_ID_RE, 'must be a worker id <name>-<kind>-<6 digits>').nullish(),
    run_id: z.union([z.number().int().positive(), z.string().regex(/^\d{1,18}$/)]).nullish(),
    claims: z.array(z.unknown()).min(1).max(MAX_BATCH),
  })
  .strict();

/**
 * Who is writing: the ingest token (any internal worker), an external worker's own token, or a
 * signed-in account writing its own user/<id>/* layers (CONTRACTS §16) or, with `team`, the Team
 * space (§17). An account names no worker and no run. `people` is the server writing a person's
 * change to the public graph (§19): the body, ids included, is built by changes.ts.
 */
export type Actor = { kind: 'ingest' } | { kind: 'worker'; workerId: string } | AccountActor | PeopleActor;
export interface PeopleActor {
  kind: 'people';
  userId: string;
  meta: EditMeta;
  /** A suggestion being tried out: the steward who accepts it is told of a removal, not its author. */
  rehearsal?: boolean;
  /** Runs in the same transaction, after the write; throwing undoes the write. */
  then?: (tx: Tx, action: string | null) => Promise<void>;
}
const byPerson = (a: Actor): a is AccountActor | PeopleActor => a.kind === 'user' || a.kind === 'people';
export interface AccountActor {
  kind: 'user';
  userId: string;
  /** Recorded with a change to the Team space. */
  meta?: EditMeta;
  /** A change being tried out: as for people, a removal is not told of. */
  rehearsal?: boolean;
  /** Runs in the same transaction, after the write; throwing undoes the write. */
  after?: () => Promise<void>;
  /** May write firm/*. */
  team: boolean;
  /** There is an end to what they may keep in their own layers. */
  limited: boolean;
  /** The private layers this account sees, so its claims may refer to what is in them. */
  visible: readonly string[];
}

type Ref = z.infer<typeof refSchema>;
export type ClaimIn = z.infer<typeof claimSchema>;

export interface WriteResult {
  written: number;
  minted: number;
  /** Claims left out because they are about something that was removed on request (§20). */
  removed?: number;
}

export interface ParsedLayer {
  id: string;
  scope: 'public' | 'firm' | 'team' | 'user';
  owner: string | null;
  source: string;
}

export function parseLayer(id: string): ParsedLayer | null {
  const m = LAYER_RE.exec(id);
  if (!m) return null;
  if (m[1]) return { id, scope: m[1] as 'public' | 'firm', owner: null, source: m[2]! };
  return { id, scope: m[3] as 'team' | 'user', owner: m[4]!, source: m[5]! };
}

const refId = (r: Ref): string => ('id' in r ? r.id : r.mint.id);
const kindFromId = (id: string): string => ENTITY_ID_RE.exec(id)![2]!;

function zodMessage(err: z.ZodError, prefix = ''): string {
  return err.issues
    .map((i) => {
      const path = [prefix, ...i.path.map(String)].filter(Boolean).join('.');
      return path ? `${path}: ${i.message}` : i.message;
    })
    .join('; ');
}

function isScalar(v: unknown): boolean {
  return v === null || ['string', 'number', 'boolean'].includes(typeof v);
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function checkValueType(p: Predicate, value: unknown): string | null {
  if (value === null || value === undefined) return 'attribute claims need a non-null value';
  // value_type json (e.g. milestone {title, kind, url}): the value is a JSON object, nothing else.
  if (p.meta.value_type === 'json') return isPlainObject(value) ? null : 'value must be a JSON object';
  if (Array.isArray(value)) {
    return value.every(isScalar) ? null : 'attribute value must be a JSON scalar or an array of scalars';
  }
  if (!isScalar(value)) return 'attribute value must be a JSON scalar or an array of scalars';
  switch (p.meta.value_type) {
    case 'int':
      return Number.isInteger(value) ? null : 'value must be an integer';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value) ? null : 'value must be a number';
    case 'bool':
      return typeof value === 'boolean' ? null : 'value must be a boolean';
    case 'text':
    case 'url':
    case 'date':
      return typeof value === 'string' ? null : 'value must be a string';
    default:
      return null;
  }
}

/** Validates one claim's shape against the vocabulary. Entity existence is checked later in SQL. */
function validateClaim(c: ClaimIn, vocab: Vocab, layer: ParsedLayer): string[] {
  const errors: string[] = [];
  const p = vocab.predicates.get(c.predicate);
  if (!p) return [`unknown predicate ${JSON.stringify(c.predicate)}`];

  if ('mint' in c.subject && kindFromId(c.subject.mint.id) !== c.subject.mint.kind) {
    errors.push(`subject.mint: id kind does not match kind ${JSON.stringify(c.subject.mint.kind)}`);
  }
  if (c.object && 'mint' in c.object && kindFromId(c.object.mint.id) !== c.object.mint.kind) {
    errors.push(`object.mint: id kind does not match kind ${JSON.stringify(c.object.mint.kind)}`);
  }
  // Kinds are encoded in ids, so subject/object kind checks need no DB lookup.
  const subjectKind = kindFromId(refId(c.subject));
  if (!p.subject_kinds.includes(subjectKind)) {
    errors.push(`subject kind ${subjectKind} not allowed for ${p.id} (expected ${p.subject_kinds.join('|')})`);
  }

  if (isEdge(p)) {
    if (!c.object) errors.push(`${p.id} is an edge: object is required`);
    else {
      const objectKind = kindFromId(refId(c.object));
      // object_kind '*' (e.g. follows) accepts any entity kind.
      if (p.object_kind !== '*' && objectKind !== p.object_kind) {
        errors.push(`object kind ${objectKind} must be ${p.object_kind} for ${p.id}`);
      }
    }
    const v = c.value;
    if (v !== undefined && v !== null && (typeof v !== 'object' || Array.isArray(v))) {
      errors.push('edge value must be an object of edge props or null');
    } else if (v && 'episode' in v && (typeof v.episode !== 'string' || !/^[a-zA-Z0-9_.:-]{1,100}$/.test(v.episode))) {
      errors.push('episode must be a stable key of 1–100 letters, digits, underscores, periods, colons or dashes');
    }
  } else {
    if (c.object) errors.push(`${p.id} is an attribute: object is not allowed`);
    // Retracting a `one` attribute hides whatever value wins, so the retract needs no value.
    const valuelessRetract = c.retract === true && p.cardinality === 'one' && (c.value === null || c.value === undefined);
    const typeErr = valuelessRetract ? null : checkValueType(p, c.value);
    if (typeErr) errors.push(typeErr);
    else if (!valuelessRetract && p.meta.identity && isNormalizerName(p.meta.normalize)) {
      const values = Array.isArray(c.value) ? c.value : [c.value];
      for (const v of values) {
        const err = checkNormalized(p.meta.normalize, v);
        if (err) errors.push(`identity value ${JSON.stringify(v)} ${err}`);
      }
    }
  }

  if (p.meta.private && layer.scope === 'public') {
    errors.push(`${p.id} is private and cannot be written to a public layer`);
  }
  if (c.valid_from && c.valid_to && isoToMs(c.valid_from) > isoToMs(c.valid_to)) {
    errors.push('valid_from must not be after valid_to');
  }
  return errors;
}

interface ParsedBody {
  layer: ParsedLayer;
  worker: string | null;
  runId: string | null;
  claims: ClaimIn[];
}

function checkRefs(actor: Actor, claims: ClaimIn[]): ErrorDetail[] {
  if (actor.kind !== 'user') return [];
  return claims.flatMap((c, index) => (c.source_ref.startsWith('sync:') ? [{ index, message: 'source_ref: sync: is for POST /v0/sync' }] : []));
}

function parseBody(body: unknown, actor: Actor): ParsedBody {
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) throw validation([{ index: -1, message: zodMessage(parsed.error) }]);
  const layer = parseLayer(parsed.data.layer)!;
  const runId = parsed.data.run_id == null ? null : String(parsed.data.run_id);
  const worker = parsed.data.worker ?? null;
  if (byPerson(actor) && (worker !== null || runId !== null)) {
    throw validation([{ index: -1, message: 'worker and run_id are for bots; leave them out' }]);
  }
  if (!byPerson(actor) && worker === null) throw validation([{ index: -1, message: 'worker: is required' }]);
  const details: ErrorDetail[] = [];
  const claims: ClaimIn[] = [];
  parsed.data.claims.forEach((raw, index) => {
    const r = claimSchema.safeParse(raw);
    if (!r.success) details.push({ index, message: zodMessage(r.error) });
    else claims.push(r.data);
  });
  if (details.length) throw validation(details);
  return { layer, worker, runId, claims };
}

interface WorkerRow {
  id: string;
  kind: string;
  owner: string;
  layers: string[];
  status: string;
}

/**
 * CONTRACTS §12 checks that need the database: the worker exists, is active, may act for this
 * caller and write this layer; the run (if any) belongs to it; evidence where its kind needs it.
 */
async function checkProvenance(tx: Tx, actor: Actor, body: ParsedBody): Promise<void> {
  if (byPerson(actor)) return;
  const [w] = await tx<WorkerRow[]>`
    select id, kind, owner, layers, status from worker where id = ${body.worker}`;
  if (!w) throw validation([{ index: -1, message: `worker ${body.worker} does not exist` }]);
  if (actor.kind === 'ingest' && w.owner !== 'rebox') {
    throw forbidden(`the ingest token may only act as internal workers; ${w.id} is owned by ${w.owner}`);
  }
  if (actor.kind === 'worker' && actor.workerId !== w.id) throw forbidden(`this token may only act as worker ${actor.workerId}`);
  const details: ErrorDetail[] = [];
  if (w.status !== 'active') details.push({ index: -1, message: `worker ${w.id} is ${w.status}, not active` });
  if (!w.layers.includes(body.layer.id)) {
    details.push({ index: -1, message: `worker ${w.id} may not write layer ${body.layer.id} (allowed: ${w.layers.join(', ')})` });
  }
  if (body.runId !== null) {
    const [run] = await tx<{ worker_id: string }[]>`select worker_id from run where id = ${body.runId}::bigint`;
    if (!run) details.push({ index: -1, message: `run ${body.runId} does not exist` });
    else if (run.worker_id !== w.id) details.push({ index: -1, message: `run ${body.runId} belongs to worker ${run.worker_id}` });
  }
  if (EVIDENCE_REQUIRED.has(w.kind)) {
    body.claims.forEach((c, index) => {
      if (!c.evidence || c.evidence.length === 0) details.push({ index, message: `evidence is required for ${w.kind} workers` });
    });
  }
  if (details.length) throw validation(details);
}

/** An account writes its own user/<id>/<source> layers, and firm/<source> with Team access. */
export function requireLayerWrite(actor: AccountActor, layer: ParsedLayer): void {
  if (layer.scope === 'user' && layer.owner === actor.userId) return;
  if (layer.scope === 'firm') {
    if (actor.team) return;
    throw forbidden('only an editor may write to the Team space');
  }
  throw forbidden(`you may only write your own layers (user/${actor.userId}/<source>)${actor.team ? ' and the Team space (firm/<source>)' : ''}`);
}

/**
 * A private layer mints only `local:` ids that carry the layer's prefix: a private id can then
 * never stand in the way of a public one or of another account's. `known` are the ids that already
 * exist and are visible to a bot, which may name them as mints too.
 */
function checkMints(layer: ParsedLayer, claims: ClaimIn[], known: ReadonlySet<string> = new Set()): ErrorDetail[] {
  const prefix = mintPrefix(layer);
  const details: ErrorDetail[] = [];
  claims.forEach((c, index) => {
    for (const ref of [c.subject, c.object]) {
      if (!ref || !('mint' in ref) || known.has(ref.mint.id)) continue;
      const m = ENTITY_ID_RE.exec(ref.mint.id)!;
      const tail = ref.mint.id.slice(`${m[1]}:${m[2]}:`.length);
      if (m[1] !== 'local' || !tail.startsWith(prefix)) {
        details.push({ index, message: `ids you mint must look like local:${ref.mint.kind}:${prefix}<id>` });
      }
    }
  });
  return details;
}

/** Leaves out what was removed on request: silently for a bot, which will keep finding it; with an answer for a person. */
async function withoutRemoved(tx: Tx, actor: Actor, bot: string | null, claims: ClaimIn[], newIds: string[], vocab: Vocab): Promise<ClaimIn[]> {
  const gone = await removedClaims(
    tx,
    claims.map((c) => ({ subject: refId(c.subject), object: c.object ? refId(c.object) : null, predicate: c.predicate, value: c.value, url: c.evidence?.[0]?.url })),
    newIds,
    vocab,
    byPerson(actor) ? null : bot,
  );
  if (byPerson(actor) && gone.includes(true)) {
    throw new ApiError(409, 'removed', 'this was removed from the graph on request, so it cannot be added again');
  }
  return claims.filter((_, i) => !gone[i]);
}

interface MintRequest {
  id: string;
  kind: string;
  firstIndex: number;
}

/** Collects mints, rejecting the same id minted with two kinds in one batch. */
function collectMints(claims: ClaimIn[]): { mints: Map<string, MintRequest>; details: ErrorDetail[] } {
  const mints = new Map<string, MintRequest>();
  const details: ErrorDetail[] = [];
  claims.forEach((c, index) => {
    for (const ref of [c.subject, c.object]) {
      if (!ref || !('mint' in ref)) continue;
      const prev = mints.get(ref.mint.id);
      if (!prev) mints.set(ref.mint.id, { ...ref.mint, firstIndex: index });
      else if (prev.kind !== ref.mint.kind) {
        details.push({ index, message: `${ref.mint.id} minted with conflicting kinds` });
      }
    }
  });
  return { mints, details };
}

export async function ensureLayer(tx: Tx, layer: ParsedLayer, actor: Actor): Promise<boolean> {
  const [existing] = await tx<{ scope: string }[]>`select scope::text from layer where id = ${layer.id}`;
  if (existing) return false;
  if (actor.kind === 'user' || (actor.kind === 'worker' && layer.scope === 'firm')) {
    await tx`
      insert into layer (id, scope, owner, source, status) values (${layer.id}, ${layer.scope}, ${layer.owner}, ${layer.source}, 'ready')
      on conflict (id) do nothing`;
    return false;
  }
  if (layer.scope !== 'public') {
    throw validation([{ index: -1, message: `layer ${layer.id} does not exist (only public/* layers are auto-created)` }]);
  }
  await tx`
    insert into layer (id, scope, owner, source) values (${layer.id}, 'public', null, ${layer.source})
    on conflict (id) do nothing`;
  return true;
}

/**
 * Inserts minted entities that don't exist yet. An existing id is reused, not an error; whether it
 * is visible and of the right kind is checked afterwards by checkReferences. A public write takes
 * over an id that a private layer minted (migration 0015). Returns the number of new entities.
 */
async function mintEntities(tx: Tx, layer: ParsedLayer, claims: ClaimIn[], mints: Map<string, MintRequest>): Promise<number> {
  if (mints.size === 0) return 0;
  const ids = [...mints.keys()];
  const visible = async () =>
    new Set((await tx<{ id: string }[]>`select id from entity where id = any(${ids}::text[])`).map((r) => r.id));
  if (layer.scope !== 'public') {
    const details = checkMints(layer, claims, await visible());
    if (details.length) throw validation(details);
  }
  const kinds = ids.map((id) => mints.get(id)!.kind);
  const inserted = await tx<{ id: string }[]>`
    insert into entity (id, kind, home_layer)
    select id, kind, ${layer.id} from unnest(${ids}::text[], ${kinds}::text[]) as m(id, kind)
    on conflict (id) do nothing
    returning id`;
  if (layer.scope === 'public' && inserted.length < ids.length) {
    const seen = await visible();
    const hidden = ids.filter((id) => !seen.has(id));
    if (hidden.length) await tx`select rebox_publish_entities(${hidden}::text[], ${layer.id})`;
  }
  return inserted.length;
}

/** Every referenced id must be visible to the writer now (after minting). */
async function checkReferences(tx: Tx, claims: ClaimIn[]): Promise<void> {
  const ids = new Set<string>();
  for (const c of claims) {
    ids.add(refId(c.subject));
    if (c.object) ids.add(refId(c.object));
  }
  const rows = await tx<{ id: string; kind: string }[]>`select id, kind from entity where id = any(${[...ids]}::text[])`;
  const kindOf = new Map(rows.map((r) => [r.id, r.kind]));
  const details: ErrorDetail[] = [];
  claims.forEach((c, index) => {
    for (const [side, ref] of [['subject', c.subject], ['object', c.object]] as const) {
      if (!ref) continue;
      const id = refId(ref);
      const kind = kindOf.get(id);
      if (kind === undefined) details.push({ index, message: `${side} ${id} does not exist or is not visible` });
      else if (kind !== kindFromId(id)) details.push({ index, message: `${side} ${id} exists with kind ${kind}` });
    }
  });
  if (details.length) throw validation(details);
}

interface ClaimRow {
  /** Index of the claim in the request (the last occurrence of its key). */
  index: number;
  row: Record<string, unknown>;
}

/**
 * The rows to upsert, one per claim_identity_uq key. Duplicate keys within one batch keep the last
 * occurrence (latest write wins) since ON CONFLICT cannot touch a row twice in one statement.
 */
function claimRows(claims: ClaimIn[], request: ClaimIn[] = claims): ClaimRow[] {
  const byKey = new Map<string, ClaimRow>();
  claims.forEach((c, i) => {
    const index = request === claims ? i : request.indexOf(c);
    const subject = refId(c.subject);
    const object = c.object ? refId(c.object) : null;
    const key = JSON.stringify([c.source_ref, subject, c.predicate, object ?? '', object ? episode(c.value) : '']);
    byKey.delete(key); // keep insertion order = last occurrence
    byKey.set(key, {
      index,
      row: {
        subject,
        predicate: c.predicate,
        object_id: object,
        value: c.value === undefined ? null : c.value,
        valid_from: c.valid_from ?? null,
        valid_to: c.valid_to ?? null,
        retract: c.retract ?? false,
        source_ref: c.source_ref,
        evidence: c.evidence && c.evidence.length ? c.evidence.map(compactEvidence) : null,
      },
    });
  });
  return [...byKey.values()];
}

/**
 * Upserts claim rows on the claim_identity_uq key (see claimRows for duplicates in one batch).
 * Re-sending an unchanged claim is a no-op: no updated_at bump (which would reorder the fold's
 * "newest wins" tie-break) and no `change` row. A changed claim takes the writing worker and run.
 * An unchanged re-send by another worker of the same layer keeps the original attribution (so
 * two spiders sharing a layer do not churn), except that rows written before migration 0005
 * (worker_id null) are attributed to the first worker that re-sends them. Returns the number of
 * rows inserted or changed.
 */
async function upsertClaims(tx: Tx, layer: string, worker: string | null, runId: string | null, rows: ClaimRow[]): Promise<number> {
  const result = await tx`
    insert into claim (layer_id, subject, predicate, object_id, value, valid_from, valid_to, retract, source_ref,
                       worker_id, run_id, evidence)
    select ${layer}, x.subject, x.predicate, x.object_id, x.value, x.valid_from, x.valid_to,
           coalesce(x.retract, false), x.source_ref, ${worker}::text, ${runId}::bigint, x.evidence
    from jsonb_to_recordset(${tx.json(rows.map((r) => r.row) as never)}::jsonb) as x(
      subject text, predicate text, object_id text, value jsonb,
      valid_from timestamptz, valid_to timestamptz, retract boolean, source_ref text, evidence jsonb)
    on conflict (layer_id, source_ref, subject, predicate, coalesce(object_id, ''), rebox_episode(object_id, value))
    do update set value = excluded.value, valid_from = excluded.valid_from, valid_to = excluded.valid_to,
                  retract = excluded.retract, evidence = excluded.evidence, worker_id = excluded.worker_id,
                  run_id = excluded.run_id, updated_at = now()
    where (claim.value, claim.valid_from, claim.valid_to, claim.retract, claim.evidence)
          is distinct from (excluded.value, excluded.valid_from, excluded.valid_to, excluded.retract, excluded.evidence)
       or (claim.worker_id is null and excluded.worker_id is not null)`;
  return result.count;
}

/** Drops null/absent optional evidence fields so stored evidence compares equal on re-send. */
function compactEvidence(e: Evidence): Evidence {
  const out: Evidence = { url: e.url };
  if (e.author != null) out.author = e.author;
  if (e.quote != null) out.quote = e.quote;
  if (e.observed_at != null) out.observed_at = e.observed_at;
  return out;
}

/** What a member may keep in their own layers. On an open graph anyone can be one, so it has an end. */
export const MEMBER_LIMITS = { layers: 20, claims: 50_000, crmBytes: 50_000_000 };

export async function checkRoom(tx: Tx, userId: string): Promise<void> {
  const layers = (await tx<{ id: string }[]>`select id from layer where scope = 'user' and owner = ${userId}`).map((l) => l.id);
  if (layers.length > MEMBER_LIMITS.layers) throw conflict(`a member may have ${MEMBER_LIMITS.layers} layers of their own`);
  const [row] = await tx<{ full: boolean }[]>`
    select count(*) > ${MEMBER_LIMITS.claims} as full from (select 1 from claim where layer_id = any(${layers}::text[]) limit ${MEMBER_LIMITS.claims + 1}) c`;
  if (row!.full) throw conflict(`a member may keep ${MEMBER_LIMITS.claims.toLocaleString('en-US')} facts of their own; forget some first`);
}

/** Upserts an account's claims; in a shared layer they belong to the people worker and are recorded as edits. */
async function upsertPersonClaims(tx: Tx, layer: ParsedLayer, actor: AccountActor | PeopleActor, rows: ClaimRow[]): Promise<number> {
  if (layer.scope === 'user') {
    const written = await upsertClaims(tx, layer.id, null, null, rows);
    if (actor.kind === 'user' && actor.limited && written) await checkRoom(tx, actor.userId);
    if (actor.kind === 'user') await actor.after?.();
    return written;
  }
  const keys = rows.map((r) => r.row as unknown as ClaimKey);
  const before = await claimStates(tx, layer.id, keys);
  const written = await upsertClaims(tx, layer.id, PEOPLE_WORKER, null, rows);
  const action =
    written > 0 ? await recordEdits(tx, layer.id, actor.userId, before, await claimStates(tx, layer.id, keys), actor.meta ?? {}) : null;
  if (actor.kind === 'people') await actor.then?.(tx, action);
  else await actor.after?.();
  return written;
}

/**
 * Part of a larger transaction (sync.ts), whose view must be the one `write` would set: the layer,
 * every public one, and what the account sees that the layer's readers see too. What an account's
 * programs send is not an edit by hand, so it leaves no history. `claims` are built by the server:
 * a detail's index is a position in them.
 */
export async function writeSynced(tx: Tx, layer: ParsedLayer, claims: ClaimIn[], vocab: Vocab): Promise<number> {
  const details = checkMints(layer, claims);
  claims.forEach((c, index) => {
    for (const message of validateClaim(c, vocab, layer)) details.push({ index, message });
  });
  if (details.length) throw validation(details.sort((a, b) => a.index - b.index));
  // Like a bot, a program goes on finding what was taken down, so that is left out and the rest is kept.
  const gone =
    layer.scope === 'user'
      ? []
      : await removedClaims(
          tx,
          claims.map((c) => ({ subject: refId(c.subject), object: c.object ? refId(c.object) : null, predicate: c.predicate, value: c.value })),
          [...collectMints(claims).mints.keys()],
          vocab,
          null,
        );
  const kept = claims.filter((_, i) => !gone[i]);
  if (kept.length === 0) return 0;
  await mintEntities(tx, layer, kept, collectMints(kept).mints);
  await checkReferences(tx, kept);
  return upsertClaims(tx, layer.id, layer.scope === 'user' ? null : PEOPLE_WORKER, null, claimRows(kept));
}

/**
 * A page of another graph's facts, for the public layer that holds the copy (upstream/apply.ts). `mints`
 * are entries that must exist even with nothing said about them. What this graph cannot hold is left out
 * and counted: one odd fact must not stop the rest. The transaction's view must be able to write the layer.
 */
export async function writeCopied(tx: Tx, layer: ParsedLayer, worker: string, claims: readonly unknown[], mints: readonly string[], vocab: Vocab): Promise<{ kept: ClaimIn[]; written: number; skipped: number }> {
  const valid = claims.flatMap((raw) => {
    const r = claimSchema.safeParse(raw);
    return r.success && validateClaim(r.data, vocab, layer).length === 0 ? [r.data] : [];
  });
  const wanted = new Map(mints.map((id) => [id, { id, kind: kindFromId(id), firstIndex: -1 }]));
  for (const [id, m] of collectMints(valid).mints) wanted.set(id, m);
  const gone = await removedClaims(
    tx,
    valid.map((c) => ({ subject: refId(c.subject), object: c.object ? refId(c.object) : null, predicate: c.predicate, value: c.value, url: c.evidence?.[0]?.url })),
    [...wanted.keys()],
    vocab,
    worker,
  );
  const kept = valid.filter((_, i) => !gone[i]);
  for (const { key } of await tx<{ key: string }[]>`select key from removed_key where key = any(${[...wanted.keys()]}::text[])`) wanted.delete(key);
  await mintEntities(tx, layer, kept, wanted);
  const written = kept.length ? await upsertClaims(tx, layer.id, worker, null, claimRows(kept)) : 0;
  return { kept, written, skipped: claims.length - valid.length };
}

export interface Writer {
  write(body: unknown, actor?: Actor): Promise<WriteResult>;
}

export function createWriter(db: Db, vocabCache: VocabCache): Writer {
  return {
    async write(body, actor = { kind: 'ingest' }) {
      const parsed = parseBody(body, actor);
      const { layer, claims } = parsed;
      const vocab = await vocabCache.get();

      const details: ErrorDetail[] = [];
      if (actor.kind === 'user') {
        requireLayerWrite(actor, layer);
        details.push(...checkMints(layer, claims), ...checkRefs(actor, claims));
      }
      claims.forEach((c, index) => {
        for (const message of validateClaim(c, vocab, layer)) details.push({ index, message });
      });
      details.push(...collectMints(claims).details);
      if (details.length) throw validation(details.sort((a, b) => a.index - b.index));

      // CONTRACTS §2: the ingest token sees all public layers (read fresh, inside the same
      // statement) plus the target layer, and writes only the target layer.
      // A Team claim may point only at what the whole team can see, so personal layers stay out.
      const own = actor.kind !== 'user' ? [] : layer.scope === 'user' ? actor.visible : actor.visible.filter((id) => !id.startsWith('user/'));
      const view = { visible: [...new Set([layer.id, ...own])], writable: [layer.id], allPublic: true };
      let kept = claims;
      let { mints } = collectMints(claims);
      let rows = claimRows(claims);
      try {
        const result = await db.withView(view, async (tx) => {
          await checkProvenance(tx, actor, parsed);
          if (layer.scope !== 'user' && !(byPerson(actor) && actor.rehearsal)) {
            kept = await withoutRemoved(tx, actor, parsed.worker, claims, [...mints.keys()], vocab);
            if (kept.length < claims.length) {
              ({ mints } = collectMints(kept));
              rows = claimRows(kept, claims);
            }
          }
          const created = await ensureLayer(tx, layer, actor);
          const minted = await mintEntities(tx, layer, kept, mints);
          await checkReferences(tx, kept);
          const written =
            byPerson(actor) ? await upsertPersonClaims(tx, layer, actor, rows) : await upsertClaims(tx, layer.id, parsed.worker, parsed.runId, rows);
          if (byPerson(actor)) await tx`update account set last_seen_at = now() where id = ${actor.userId}`;
          else await tx`update worker set last_seen_at = now() where id = ${parsed.worker}`;
          return { written, minted, created };
        });
        if (result.created) db.invalidatePublicLayers();
        const removed = claims.length - kept.length;
        return { written: result.written, minted: result.minted, ...(removed ? { removed } : {}) };
      } catch (err) {
        if (err instanceof ApiError) throw err;
        if (isClaimDataError(err)) {
          const details = await attributeClaimErrors(db, view, actor, { ...parsed, claims: kept }, mints, rows);
          if (details.length) throw validation(details);
        }
        throw mapDbError(err);
      }
    },
  };
}

/** Thrown inside the diagnostic transaction so it always rolls back. */
class Diagnosed extends Error {
  constructor(readonly details: ErrorDetail[]) {
    super('diagnosed');
  }
}

const dbErrorCode = (err: unknown): string => String((err as { code?: unknown })?.code ?? '');

/**
 * Database errors that a single claim's data can cause (CONTRACTS §5 "rejected by database"):
 * data exceptions (22xxx: bad dates, NUL bytes in text, ...), integrity violations (23xxx: an
 * entity deleted by a concurrent merge/split) and program limits (54000: a value too large for
 * the value_text index). Permission errors (42501) and everything else are about the batch.
 */
function isClaimDataError(err: unknown): boolean {
  const code = dbErrorCode(err);
  return code.startsWith('22') || code.startsWith('23') || code === '54000';
}

/**
 * After a batch failed with a claim data error: replays the same steps in a fresh transaction,
 * upserting the claims one by one, each in a savepoint, and collects the ones the database
 * refuses with their request index. The transaction is always rolled back (a 400 writes nothing).
 * Returns [] when no single claim fails on its own (e.g. a race that has passed); the caller
 * then reports the original error at index -1.
 */
async function attributeClaimErrors(
  db: Db,
  view: View,
  actor: Actor,
  parsed: ParsedBody,
  mints: Map<string, MintRequest>,
  rows: ClaimRow[],
): Promise<ErrorDetail[]> {
  try {
    await db.withView(view, async (tx) => {
      await checkProvenance(tx, actor, parsed);
      await ensureLayer(tx, parsed.layer, actor);
      await mintEntities(tx, parsed.layer, parsed.claims, mints);
      await checkReferences(tx, parsed.claims);
      const details: ErrorDetail[] = [];
      for (const r of rows) {
        try {
          await tx.savepoint((sp) => upsertClaims(sp, parsed.layer.id, parsed.worker, parsed.runId, [r]));
        } catch (err) {
          if (!isClaimDataError(err)) throw err;
          const e = err as { message?: string };
          details.push({ index: r.index, message: `rejected by database: ${e.message ?? dbErrorCode(err)}` });
        }
      }
      throw new Diagnosed(details);
    });
  } catch (err) {
    if (err instanceof Diagnosed) return err.details;
    return []; // the diagnosis itself failed before reaching the claims: report the original error
  }
  return [];
}

/** Maps constraint violations that slip past validation (e.g. races) to a 400, never a 500. */
function mapDbError(err: unknown): unknown {
  const e = err as { code?: string; message?: string };
  if (e.code === '23503' || e.code === '23514' || e.code === '42501' || e.code === '22007' || e.code === '22008') {
    return validation([{ index: -1, message: `rejected by database: ${e.message ?? e.code}` }]);
  }
  return err;
}
