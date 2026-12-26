import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Config } from './config.js';
import { NO_VIEW, type Db, type Tx, type View } from './db.js';
import { ApiError, badRequest } from './errors.js';
import type { Writes } from './settings.js';

export type Role = 'anonymous' | 'ingest' | 'admin' | 'worker' | 'user';

/** What an account may do on this graph, least first (CONTRACTS §17). */
export const GRAPH_ROLES = ['member', 'editor', 'steward', 'owner'] as const;
export type GraphRole = (typeof GRAPH_ROLES)[number];

export interface Principal {
  role: Role;
  /** role 'user': the account's role on this graph, read on every request. */
  graphRole?: GraphRole;
  /** The signed-in account (role 'user'), or the dev-only X-Rebox-Viewer; adds that user's and their teams' layers. */
  viewer: string | null;
  /** role 'worker': the external worker this token belongs to (CONTRACTS §12). */
  workerId?: string;
  /**
   * The account that asked to be answered as everyone is (X-Rebox-See: everyone). It reads and may do what
   * a visitor does, but it is let into a graph for members only, where everyone means every member.
   */
  seenBy?: string;
  /** The account asked to be answered as the rest of its team is (X-Rebox-See: team): its own layers stay out of sight. */
  asTeam?: true;
  /** An assistant asks for the account, over MCP only (CONTRACTS §23). */
  assistant?: Assistant;
  /** A program with an app key asks for the account (docs/PROTOCOL.md). */
  app?: App;
}

/** How much an assistant sees: what everyone sees, the Team space as well, or the account's own space too. */
export const REACHES = ['everyone', 'team', 'me'] as const;
export type Reach = (typeof REACHES)[number];

export interface Assistant {
  id: string;
  name: string;
  sees: Reach;
  writes: boolean;
}

/** What an app key reads on top of what everyone sees: what its own source wrote, the Team space, or all the account sees. */
export const APP_READS = ['own', 'team', 'me'] as const;

/** What an app key may do to the public graph: nothing, propose changes, or make them, as far as its account may. */
export const APP_EDITS = ['none', 'suggest', 'publish'] as const;

export interface App {
  id: string;
  name: string;
  /** The one source it writes; null when it only reads. */
  source: string | null;
  /** May write that source in the Team space too. */
  team: boolean;
  reads: (typeof APP_READS)[number];
  edits: (typeof APP_EDITS)[number];
}

/** Whether a caller gets past the door of a graph for members only (CONTRACTS §15). */
export const isMember = (p: Principal): boolean => p.role !== 'anonymous' || p.seenBy !== undefined;

/** External worker tokens: `rbxw_<worker id>_<32 hex>` (CONTRACTS §12). */
const WORKER_TOKEN_RE = /^rbxw_([a-z0-9][a-z0-9-]{2,62})_([0-9a-f]{32})$/;

export function sha256Hex(s: string): string {
  return createHash('sha256').update(s).digest('hex');
}

/** A new external worker token and the hash to store (the token itself is never stored). */
export function newWorkerToken(workerId: string): { token: string; hash: string } {
  const token = `rbxw_${workerId}_${randomBytes(16).toString('hex')}`;
  return { token, hash: sha256Hex(token) };
}

export const USER_ID_RE = /^[a-z0-9][a-z0-9_.-]{0,63}$/;
const VIEWER_RE = USER_ID_RE;
/** Account tokens: `rbxu_<account id>_<32 hex>` (CONTRACTS §16). */
const USER_TOKEN_RE = /^rbxu_([a-z0-9][a-z0-9_.-]{0,63})_([0-9a-f]{32})$/;

export function newUserToken(userId: string): { token: string; hash: string } {
  const token = `rbxu_${userId}_${randomBytes(16).toString('hex')}`;
  return { token, hash: sha256Hex(token) };
}

/** Assistant keys: `rbxa_<assistant id>_<32 hex>` (CONTRACTS §23). */
const ASSISTANT_KEY_RE = /^rbxa_[0-9a-f]{12}_[0-9a-f]{32}$/;

export const newAssistantId = () => randomBytes(6).toString('hex');

/** `rbxa_` opens the graph; `rbxr_` only gets an assistant that signed in its next pair. */
export function newAssistantKey(id: string, kind: 'rbxa' | 'rbxr' = 'rbxa'): { key: string; hash: string } {
  const key = `${kind}_${id}_${randomBytes(16).toString('hex')}`;
  return { key, hash: sha256Hex(key) };
}

/** The prefix every id an account mints must carry, so two accounts can never claim the same id. */
export function localIdPrefix(userId: string): string {
  return `u${sha256Hex(userId).slice(0, 10)}-`;
}

/** The prefix every id minted in the Team space must carry. */
export const TEAM_ID_PREFIX = 't-';

/** What follows `local:<kind>:` in every id minted in a private layer, so layers never share one. */
export function mintPrefix(layer: { scope: string; owner: string | null }): string {
  if (layer.scope === 'firm') return TEAM_ID_PREFIX;
  return layer.scope === 'team' ? `g${localIdPrefix(layer.owner!).slice(1)}` : localIdPrefix(layer.owner!);
}

/** App keys: `rbxc_<app id>_<32 hex>` (docs/PROTOCOL.md). */
const APP_KEY_RE = /^rbxc_[0-9a-f]{12}_[0-9a-f]{32}$/;

export function newAppKey(): { id: string; key: string; hash: string } {
  const id = randomBytes(6).toString('hex');
  const key = `rbxc_${id}_${randomBytes(16).toString('hex')}`;
  return { id, key, hash: sha256Hex(key) };
}

function digest(s: string): Buffer {
  return createHash('sha256').update(s).digest();
}

/** Constant-time string comparison (hashing first makes lengths equal). */
export function tokenEquals(given: string, expected: string): boolean {
  return timingSafeEqual(digest(given), digest(expected));
}

export const unauthorized = () => new ApiError(401, 'unauthorized', 'invalid or missing credentials');
export const forbidden = (message = 'forbidden') => new ApiError(403, 'forbidden', message);

/**
 * An external worker token is valid when its worker exists, is not revoked, and the stored
 * sha256 matches (compared in constant time). Paused workers authenticate; the writer then
 * rejects their writes as not active.
 */
async function verifyWorkerToken(db: Db, token: string): Promise<string | null> {
  const m = WORKER_TOKEN_RE.exec(token);
  if (!m) return null;
  const id = m[1]!;
  const [row] = await db.withView(NO_VIEW, (tx) =>
    tx<{ token_hash: string | null; status: string }[]>`select token_hash, status from worker where id = ${id}`,
  );
  // Hash and compare even when the row is missing, so timing does not reveal which ids exist.
  const expected = Buffer.from(row?.token_hash ?? sha256Hex(`missing:${id}`), 'hex');
  const given = createHash('sha256').update(token).digest();
  const ok = expected.length === given.length && timingSafeEqual(expected, given);
  if (!row || !row.token_hash || !ok || row.status === 'revoked') return null;
  return id;
}

/** Of a session `s`: not over, and used recently enough when the server ends idle ones (CONTRACTS §18). */
export const liveSession = (tx: Tx, idleMinutes: number | undefined) =>
  tx`(s.expires_at > now() ${idleMinutes ? tx`and s.last_used_at > now() - ${idleMinutes} * interval '1 minute'` : tx``})`;
/** Use is written down once an hour, or more often when a shorter pause can end a session. */
const notedAfter = (idleMinutes: number | undefined) => Math.min(60, (idleMinutes || Infinity) / 10);

/** An account token is a live session, or the token an owner handed out; both only while the account is active. */
async function verifyUserToken(db: Db, token: string, { sessionDays, idleMinutes }: Config, unnoted: boolean): Promise<{ id: string; graphRole: GraphRole } | null> {
  const id = USER_TOKEN_RE.exec(token)?.[1];
  if (!id) return null;
  const hash = sha256Hex(token);
  return db.withView(NO_VIEW, async (tx) => {
    const [row] = await tx<{ role: GraphRole; session: boolean; stale: boolean }[]>`
      select a.role, s.token_hash is not null as session,
             coalesce(case when s.token_hash is null then a.token_used_at else s.last_used_at end, '-infinity')
               < now() - ${notedAfter(idleMinutes)} * interval '1 minute' as stale
      from account a left join account_session s on s.account_id = a.id and s.token_hash = ${hash} and ${liveSession(tx, idleMinutes)}
      where a.id = ${id} and a.status = 'active' and (s.token_hash is not null or a.token_hash = ${hash})`;
    if (!row) return null;
    if (unnoted) return { id, graphRole: row.role };
    if (row.stale && !row.session) await tx`update account set last_seen_at = now(), token_used_at = now() where id = ${id}`;
    if (row.stale && row.session) {
      await tx`
        update account_session
        set last_used_at = now(), expires_at = case when renews then now() + ${sessionDays} * interval '1 day' else expires_at end
        where token_hash = ${hash}`;
      await tx`update account set last_seen_at = now() where id = ${id}`;
    }
    return { id, graphRole: row.role };
  });
}

/** The refusal of a token that was good until its hour was over. */
export const EXPIRED = 'expired_token';

/** An assistant is answered as less than the account it works for, and as nobody once the account is closed. */
async function verifyAssistantKey(db: Db, key: string): Promise<Principal | null> {
  if (!ASSISTANT_KEY_RE.test(key)) return null;
  const row = await db.withView(NO_VIEW, async (tx) => {
    const [found] = await tx<(Assistant & { account: string; role: GraphRole; stale: boolean; expired: boolean })[]>`
      select s.id, s.name, s.sees, s.writes, a.id as account, a.role, coalesce(s.expires_at < now(), false) as expired,
             s.refresh_unused or coalesce(s.last_used_at, '-infinity') < now() - interval '1 minute' as stale
      from assistant s join account a on a.id = s.account_id
      where s.token_hash = ${sha256Hex(key)} and a.status = 'active'`;
    if (found?.stale && !found.expired) await tx`update assistant set last_used_at = now(), refresh_unused = false where id = ${found.id}`;
    return found;
  });
  if (!row) return null;
  // Ordinary: it asks for the next one with its refresh token.
  if (row.expired) throw new ApiError(401, EXPIRED, 'this token has expired; use the refresh token');
  const { id, name, sees, writes } = row;
  const assistant = { id, name, sees, writes };
  if (sees === 'everyone') return { role: 'anonymous', viewer: null, seenBy: row.account, assistant };
  return { role: 'user', viewer: row.account, graphRole: row.role, assistant, ...(sees === 'team' ? { asTeam: true } : {}) };
}

/** An app acts for its account, with the account's role as it is now. */
async function verifyAppKey(db: Db, key: string, unnoted: boolean): Promise<Principal | null> {
  if (!APP_KEY_RE.test(key)) return null;
  const row = await db.withView(NO_VIEW, async (tx) => {
    const [found] = await tx<(App & { account: string; role: GraphRole; stale: boolean })[]>`
      select p.id, p.name, p.source, p.team, p.reads, p.edits, a.id as account, a.role,
             coalesce(p.last_used_at, '-infinity') < now() - interval '1 minute' as stale
      from app p join account a on a.id = p.account_id
      where p.token_hash = ${sha256Hex(key)} and a.status = 'active'`;
    if (found?.stale && !unnoted) await tx`update app set last_used_at = now() where id = ${found.id}`;
    return found;
  });
  if (!row) return null;
  const { id, name, source, team, reads, edits } = row;
  return { role: 'user', viewer: row.account, graphRole: row.role, app: { id, name, source, team, reads, edits } };
}

/**
 * Resolves the caller from headers. `unnoted`: being connected is not using an account, so nothing
 * is written down and no session is renewed (the live stream). A Bearer token that matches no configured token (nor a live
 * external worker token) is a 401, never a silent downgrade to anonymous.
 */
export async function authenticate(
  config: Config,
  headers: { authorization?: string | undefined; viewer?: string | undefined; see?: string | undefined },
  db?: Db,
  unnoted = false,
): Promise<Principal> {
  let role: Role = 'anonymous';
  let workerId: string | undefined;
  let viewer: string | null = null;
  let graphRole: GraphRole | undefined;
  const auth = headers.authorization?.trim();
  if (auth) {
    const m = /^Bearer\s+(\S+)$/i.exec(auth);
    if (!m) throw unauthorized();
    const token = m[1]!;
    if (config.adminToken && tokenEquals(token, config.adminToken)) role = 'admin';
    else if (config.ingestToken && tokenEquals(token, config.ingestToken)) role = 'ingest';
    else if (db && token.startsWith('rbxw_')) {
      const id = await verifyWorkerToken(db, token);
      if (!id) throw unauthorized();
      role = 'worker';
      workerId = id;
    } else if (db && token.startsWith('rbxu_')) {
      const account = await verifyUserToken(db, token, config, unnoted);
      if (!account) throw unauthorized();
      role = 'user';
      viewer = account.id;
      graphRole = account.graphRole;
    } else if (db && token.startsWith('rbxa_')) {
      const assistant = await verifyAssistantKey(db, token);
      if (!assistant) throw unauthorized();
      return assistant;
    } else if (db && token.startsWith('rbxc_')) {
      const app = await verifyAppKey(db, token, unnoted);
      if (!app) throw unauthorized();
      if (headers.see?.trim()) throw badRequest('an app key has one reach, set when it was made; leave X-Rebox-See out');
      return app;
    } else throw unauthorized();
  }

  const see = headers.see?.trim();
  if (see && see !== 'everyone' && see !== 'team') throw badRequest('X-Rebox-See must be everyone or team');
  if (see === 'everyone' && role === 'user') return { role: 'anonymous', viewer: null, seenBy: viewer! };

  const rawViewer = headers.viewer?.trim();
  if (rawViewer && config.env === 'dev' && role !== 'user') {
    if (!VIEWER_RE.test(rawViewer)) throw badRequest('X-Rebox-Viewer must match [a-z0-9][a-z0-9_.-]*');
    viewer = rawViewer;
  }
  return { role, viewer, ...(workerId ? { workerId } : {}), ...(graphRole ? { graphRole } : {}), ...(see === 'team' && role === 'user' ? { asTeam: true } : {}) };
}

export function requireRole(p: Principal, role: Exclude<Role, 'anonymous'>, ...more: Exclude<Role, 'anonymous'>[]): void {
  if (p.role === 'anonymous') throw unauthorized();
  if (p.role !== role && !more.includes(p.role)) throw forbidden(`requires the ${role} token`);
}

export interface Can {
  /** Propose a change to the public graph. */
  suggest: boolean;
  /** Change the public graph directly. */
  publish: boolean;
  /** Read and write the Team space (firm/*). */
  team: boolean;
  /** Decide on suggestions, merge, split, undo, and run bots. */
  review: boolean;
  vocabulary: boolean;
  /** Settings, members and invites. */
  manage: boolean;
  /** Take a person or thing down for good. */
  remove: boolean;
}

/** The one place that says what a caller may do (CONTRACTS §17). */
export function can(p: Principal, writes: Writes): Can {
  if (p.role === 'admin') return { suggest: false, publish: false, team: false, review: true, vocabulary: true, manage: true, remove: true };
  const rank = p.role === 'user' && p.graphRole ? GRAPH_ROLES.indexOf(p.graphRole) : -1;
  const editor = rank >= 1;
  const steward = rank >= 2;
  const owner = rank >= 3;
  const suggest = editor || (rank === 0 && writes !== 'closed');
  const publish = editor || (rank === 0 && writes === 'open');
  // An app writes its own source and makes sure its words are known; the rest of a role is for the person.
  if (p.app) {
    return {
      suggest: suggest && p.app.edits !== 'none', publish: publish && p.app.edits === 'publish', team: editor && p.app.team,
      review: false, vocabulary: steward, manage: false, remove: false,
    };
  }
  return {
    suggest,
    publish,
    team: editor,
    review: steward,
    vocabulary: steward,
    manage: owner,
    remove: owner,
  };
}

const NEEDS: Record<Exclude<keyof Can, 'suggest' | 'publish'>, string> = {
  team: 'an editor',
  review: 'a steward',
  vocabulary: 'a steward',
  manage: 'an owner',
  remove: 'an owner',
};

/** 401 for a caller who is not signed in, 403 for one whose role does not allow `what`. */
export function requireCan(p: Principal, what: keyof typeof NEEDS): void {
  if (p.role === 'anonymous') throw unauthorized();
  if (!can(p, 'closed')[what]) throw forbidden(`only ${NEEDS[what]} may do this`);
}

/** Who a decision is recorded under: the account, or 'admin' for the shared admin token. */
export const actorId = (p: Principal): string => (p.role === 'user' ? p.viewer! : 'admin');

/** user/<viewer>/* layers plus team/<t>/* for every team the viewer belongs to. */
export async function viewerLayers(db: Db, viewer: string): Promise<string[]> {
  return db.withView({ visible: [], writable: [] }, async (tx: Tx) => {
    const rows = await tx<{ id: string }[]>`
      select id from layer
      where (scope = 'user' and owner = ${viewer})
         or (scope = 'team' and owner in (select team_id from team_member where user_id = ${viewer}))
      order by id`;
    return rows.map((r) => r.id);
  });
}

/** The layers a caller sees on top of the public ones (CONTRACTS §2, §17). */
export async function privateLayers(db: Db, p: Principal): Promise<string[]> {
  if (p.app) return appLayers(db, p, p.app);
  const own = p.viewer && !p.asTeam ? await viewerLayers(db, p.viewer) : [];
  if (can(p, 'closed').team) return [...(await db.withView(NO_VIEW, teamLayers)), ...own];
  if (p.role === 'worker') return db.withView(NO_VIEW, (tx) => workerLayers(tx, p.workerId!));
  return own;
}

/** Whether the account behind a caller is on the team, also when an app that may do less asks for it. */
export const onTeam = (p: Principal): boolean => p.role === 'user' && p.graphRole !== undefined && p.graphRole !== 'member';

async function appLayers(db: Db, p: Principal, app: App): Promise<string[]> {
  const editor = onTeam(p);
  const [team, own] = await Promise.all([editor ? db.withView(NO_VIEW, teamLayers) : [], viewerLayers(db, p.viewer!)]);
  const written = [`user/${p.viewer}/${app.source}`, ...(app.team ? [`firm/${app.source}`] : [])];
  return [
    ...team.filter((id) => app.reads !== 'own' || written.includes(id)),
    ...own.filter((id) => app.reads === 'me' || written.includes(id)),
  ];
}

async function teamLayers(tx: Tx): Promise<string[]> {
  return (await tx<{ id: string }[]>`select id from layer where scope = 'firm' order by id`).map((r) => r.id);
}

/** A bot reads back the Team layers it may write. */
async function workerLayers(tx: Tx, workerId: string): Promise<string[]> {
  const rows = await tx<{ id: string }[]>`
    select l.id from layer l join worker w on l.id = any(w.layers) where w.id = ${workerId} and l.scope = 'firm' order by l.id`;
  return rows.map((r) => r.id);
}

/** CONTRACTS §2: every read sees all public layers, plus the caller's private ones. */
export async function readView(db: Db, p: Principal): Promise<View> {
  const [pub, extra] = await Promise.all([db.publicLayers(), privateLayers(db, p)]);
  return { visible: [...pub, ...extra], writable: [] };
}

export interface TeamAccount {
  id: string;
  name: string | null;
  avatar: string | null;
  role: GraphRole;
}

/** The accounts that share the Team space. */
export async function teamAccounts(tx: Tx): Promise<TeamAccount[]> {
  return tx<TeamAccount[]>`
    select id, name, avatar, role from account where status = 'active' and role <> 'member' order by coalesce(name, id), id`;
}

/** Admin (merge/split): sees and writes all public layers. */
export async function adminView(db: Db): Promise<View> {
  const pub = await db.publicLayers();
  return { visible: pub, writable: pub };
}
