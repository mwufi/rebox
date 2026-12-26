/** Who may use which CRM space (CONTRACTS §21). A space is one layer: Team, or the caller's own. */
import { can, forbidden, localIdPrefix, readView, requireCan, requireRole, TEAM_ID_PREFIX, type Principal } from '../auth.js';
import type { Db, View } from '../db.js';
import { notFound } from '../errors.js';
import type { Identity } from '../identity.js';
import type { AccountActor } from '../writer.js';

export type SpaceId = 'team' | 'me';

export interface Space {
  id: SpaceId;
  layer: string;
  /** The signed-in account doing the work. */
  account: string;
  /** The assistant doing it for them. */
  via?: string;
  /** May change fields and pipelines, and other people's notes and imports. */
  canManage: boolean;
  view: View;
  /** What every id created in this space starts with, after `local:<kind>:`. */
  idPrefix: string;
  /** Turns what an entry is known by into its id; nobody outside the space can work it out. */
  digest(seed: string): string;
  actor: AccountActor;
}

export interface Person {
  id: string;
  name: string | null;
  avatar: string | null;
}

export const TEAM_LAYER = 'firm/crm';
export const ownLayer = (account: string) => `user/${account}/crm`;

export async function openSpace(db: Db, identity: () => Promise<Identity>, p: Principal, id: string): Promise<Space> {
  if (id !== 'team' && id !== 'me') throw notFound('no such space');
  const team = id === 'team';
  if (team) requireCan(p, 'team');
  requireRole(p, 'user');
  if (!team && p.asTeam) throw forbidden('your own space is out of sight while you see what your team sees');
  const account = p.viewer!;
  const layer = team ? TEAM_LAYER : ownLayer(account);
  // Working in Team, a person's own layers are out of sight: otherwise a private entry of theirs could
  // be found by its domain and end up, name and all, in rows the whole team reads.
  const readable = (await readView(db, p)).visible.filter((l) => !team || l.startsWith('public/') || l.startsWith('firm/'));
  const visible = [...new Set([...readable, layer])];
  const me = await identity();
  return {
    id,
    layer,
    account,
    ...(p.assistant ? { via: p.assistant.name } : {}),
    canManage: !team || can(p, 'closed').review,
    view: { visible, writable: [layer] },
    idPrefix: team ? TEAM_ID_PREFIX : localIdPrefix(account),
    // With the layer in it, the same company in someone else's space says nothing about its id here.
    digest: (seed) => me.digest(`${layer}\n${seed}`),
    actor: { kind: 'user', userId: account, team: can(p, 'closed').team, limited: p.graphRole === 'member', visible },
  };
}

/** Team as the server itself works in it, for what a starter template sets up before anyone has signed in. */
export function serverSpace(me: Identity, actor: string): Space {
  return {
    id: 'team',
    layer: TEAM_LAYER,
    account: actor,
    canManage: true,
    view: { visible: [TEAM_LAYER], writable: [TEAM_LAYER] },
    idPrefix: TEAM_ID_PREFIX,
    digest: (seed) => me.digest(`${TEAM_LAYER}\n${seed}`),
    actor: { kind: 'user', userId: actor, team: true, limited: false, visible: [TEAM_LAYER] },
  };
}

export function requireManage(s: Space): void {
  if (!s.canManage) throw forbidden('only a steward may do this');
}
