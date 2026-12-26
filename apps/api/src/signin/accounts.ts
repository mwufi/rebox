/** Who gets an account, and with which role (CONTRACTS §18). */
import { randomBytes } from 'node:crypto';
import { GRAPH_ROLES, newUserToken, sha256Hex, USER_ID_RE, type GraphRole } from '../auth.js';
import type { Event } from '../audit.js';
import type { Tx } from '../db.js';
import { ApiError, conflict } from '../errors.js';
import type { Settings } from '../settings.js';
import type { Identity } from './providers.js';

/** The shared admin token acts under this name in the logs, so no account may take it. */
export const RESERVED_IDS = ['admin'];

export interface SignedIn {
  id: string;
  name: string | null;
  token: string;
}

export interface Invite {
  id: string;
  role: GraphRole;
  email: string | null;
  account_id: string | null;
  created_by: string;
  expires_at: Date;
}

export const newCode = () => randomBytes(16).toString('hex');

export const badInvite = () => new ApiError(404, 'invalid_invite', 'this link is no longer valid; ask for a new one');
export const accessEnded = () => new ApiError(403, 'access_ended', 'your access to this graph has ended');

/** The invite a code opens, locked, while it can still be used. */
export async function findInvite(tx: Tx, codeHash: string): Promise<Invite | null> {
  const [row] = await tx<Invite[]>`
    select id, role, email, account_id, created_by, expires_at from invite
    where code_hash = ${codeHash} and uses_left > 0 and expires_at > now()
    for update`;
  return row ?? null;
}

const consume = (tx: Tx, invite: Invite) => tx`update invite set uses_left = uses_left - 1, used = used + 1 where id = ${invite.id}`;

export async function hasOwner(tx: Tx): Promise<boolean> {
  return (await tx`select 1 from account where role = 'owner' and status = 'active' limit 1`).length > 0;
}

function idFrom(person: { handle?: string | null; name: string | null }): string {
  const slug = (person.handle ?? person.name ?? '')
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9_.-]+/g, '-')
    .replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '')
    .slice(0, 40);
  return USER_ID_RE.test(slug) ? slug : 'person';
}

export async function createAccount(
  tx: Tx,
  person: { handle?: string | null; name: string | null; avatar?: string | null },
  role: GraphRole,
): Promise<string> {
  const base = idFrom(person);
  for (let n = RESERVED_IDS.includes(base) ? 2 : 1; ; n++) {
    const id = n === 1 ? base : `${base}-${n}`;
    const [row] = await tx`
      insert into account (id, name, avatar, role) values (${id}, ${person.name}, ${person.avatar ?? null}, ${role})
      on conflict do nothing returning id`;
    if (row) return id;
  }
}

/**
 * A new session for an account. One made through a provider ends after `days`, so someone removed
 * there loses access here; without a provider there is no way back in, so each use renews it.
 */
export async function openSession(tx: Tx, accountId: string, days: number, renews: boolean): Promise<SignedIn> {
  const [account] = await tx<{ name: string | null; status: string }[]>`
    update account set last_seen_at = now() where id = ${accountId} returning name, status`;
  if (!account || account.status !== 'active') throw accessEnded();
  const { token, hash } = newUserToken(accountId);
  await tx`delete from account_session where account_id = ${accountId} and expires_at < now()`;
  await tx`
    insert into account_session (token_hash, account_id, expires_at, renews)
    values (${hash}, ${accountId}, now() + ${days} * interval '1 day', ${renews})`;
  return { id: accountId, name: account.name, token };
}

/** Ends every way into an account that was open until now: browsers, its token and unused links. */
export async function endAccess(tx: Tx, accountId: string, except: string | null = null): Promise<void> {
  await tx`delete from account_session where account_id = ${accountId} and token_hash is distinct from ${except}`;
  await tx`update account set token_hash = null, token_used_at = null where id = ${accountId}`;
  await tx`delete from assistant where account_id = ${accountId}`;
  await tx`delete from app where account_id = ${accountId}`;
  await tx`update invite set uses_left = 0 where account_id = ${accountId}`;
}

/** Someone else got a way into this account. It ends the others, so it cannot go unnoticed, and the person can see it. */
export async function enteredBy(tx: Tx, accountId: string, by: string, how: 'link' | 'token'): Promise<void> {
  await endAccess(tx, accountId);
  await tx`insert into account_entry (account_id, made_by, how) values (${accountId}, ${by}, ${how})`;
}

async function useLink(tx: Tx, invite: Invite & { account_id: string }): Promise<string> {
  await consume(tx, invite);
  if (invite.created_by !== invite.account_id) await enteredBy(tx, invite.account_id, invite.created_by, 'link');
  return invite.account_id;
}

type Record = (event: Event) => Promise<void>;

const attach = (tx: Tx, who: Identity, accountId: string) =>
  tx`insert into account_identity (issuer, subject, account_id, provider, email)
     values (${who.issuer}, ${who.subject}, ${accountId}, ${who.provider}, ${who.email})`;

const higher = (a: GraphRole, b: GraphRole) => GRAPH_ROLES.indexOf(a) > GRAPH_ROLES.indexOf(b);

/** Adds a provider identity to an account that is already signed in. */
export async function connect(tx: Tx, who: Identity, accountId: string): Promise<void> {
  const [taken] = await tx<{ account_id: string }[]>`
    select account_id from account_identity where issuer = ${who.issuer} and subject = ${who.subject} for update`;
  if (taken && taken.account_id !== accountId) throw conflict('that sign-in already belongs to another account here');
  if (!taken) await attach(tx, who, accountId);
  await tx`update account set name = coalesce(name, ${who.name}), avatar = coalesce(${who.avatar}, avatar) where id = ${accountId}`;
}

/** The account a provider identity opens, made on the first visit if an invite or a rule lets the person in. */
export async function admit(tx: Tx, who: Identity, inviteHash: string | null, settings: Settings, record: Record): Promise<string> {
  // Two tabs finishing at once must not make two accounts.
  await tx`select pg_advisory_xact_lock(hashtextextended(${`${who.issuer} ${who.subject}`}, 0))`;
  const [known] = await tx<{ id: string; role: GraphRole; status: string }[]>`
    select a.id, a.role, a.status from account_identity i join account a on a.id = i.account_id
    where i.issuer = ${who.issuer} and i.subject = ${who.subject}`;
  let invite = inviteHash ? await findInvite(tx, inviteHash) : null;

  if (known) {
    if (known.status !== 'active') throw accessEnded();
    if (invite && !invite.account_id && (!invite.email || invite.email === who.email) && higher(invite.role, known.role)) {
      await tx`update account set role = ${invite.role} where id = ${known.id}`;
      await consume(tx, invite);
      await record({ action: 'account.changed', actor: known.id, target: known.id, detail: { role: [known.role, invite.role], invite: invite.id } });
    }
    await tx`update account set avatar = coalesce(${who.avatar}, avatar) where id = ${known.id}`;
    await tx`
      update account_identity set last_used_at = now(), email = ${who.email}
      where issuer = ${who.issuer} and subject = ${who.subject}`;
    return known.id;
  }

  if (inviteHash && !invite) throw badInvite();
  if (invite?.account_id) {
    await connect(tx, who, invite.account_id);
    await record({ action: 'sign_in.connected', actor: invite.account_id, detail: { how: who.provider } });
    return useLink(tx, { ...invite, account_id: invite.account_id });
  }
  if (invite?.email && invite.email !== who.email) {
    throw new ApiError(403, 'wrong_email', 'this invite is for a different email address; sign in with the one it was sent to');
  }
  if (!invite && who.email) {
    [invite = null] = await tx<Invite[]>`
      select id, role, email, account_id, created_by, expires_at from invite
      where email = ${who.email} and account_id is null and uses_left > 0 and expires_at > now()
      order by created_at desc limit 1 for update`;
  }
  const byDomain = who.domain ? settings.join_domains.find((d) => d.domain === who.domain)?.role : undefined;
  const role = invite?.role ?? byDomain ?? (settings.joining === 'anyone' && settings.access === 'public' ? 'member' : null);
  if (!role) throw new ApiError(403, 'not_invited', 'this graph is by invitation; ask its owner for a link');
  const id = await createAccount(tx, who, role);
  await attach(tx, who, id);
  if (invite) await consume(tx, invite);
  await record({ action: 'account.made', actor: id, target: id, detail: { role, how: who.provider, ...(invite ? { invite: invite.id } : byDomain ? { domain: who.domain } : {}) } });
  return id;
}

/** Uses an invite without a provider: a sign-in link for an account, or a name on a graph that has none. */
export async function join(tx: Tx, code: string, name: string | null, hasProviders: boolean, record: Record): Promise<string> {
  const invite = await findInvite(tx, sha256Hex(code));
  if (!invite) throw badInvite();
  if (!invite.account_id && hasProviders) throw conflict('this graph has sign-in; continue with one of its providers');
  if (!invite.account_id && !name) throw new ApiError(400, 'name_required', 'tell people here your name');
  if (invite.account_id) return useLink(tx, { ...invite, account_id: invite.account_id });
  await consume(tx, invite);
  const id = await createAccount(tx, { name }, invite.role);
  await record({ action: 'account.made', actor: id, target: id, detail: { role: invite.role, how: 'link', invite: invite.id } });
  return id;
}
