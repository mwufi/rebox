/**
 * Who can see a thing. The graph's own colour says which graph you are in; the two private spaces
 * have a colour of their own (--team-*, --me-* in base.css), so what has no mark is what the graph
 * says to everybody it lets in.
 */
import type { ServerCard } from '../api';
import { scopeOf } from './format';

/** The private spaces: the team's, and the reader's own. */
export type PrivateSpace = 'team' | 'me';

export const PRIVATE_NAME: Record<PrivateSpace, string> = { team: 'Team', me: 'Only me' };
export const PRIVATE_SAYS: Record<PrivateSpace, string> = { team: 'Only your team can see this', me: 'Only you can see this' };

/** The private space a fact lives in, from its layer; null when it is shared. */
export function spaceOfLayer(layer: string): PrivateSpace | null {
  const scope = scopeOf(layer);
  return scope === 'user' ? 'me' : scope === 'firm' || scope === 'team' ? 'team' : null;
}

/** The private space an entry exists in, from its id (CONTRACTS §16); null when it is shared. */
export function spaceOfId(id: string): PrivateSpace | null {
  const mint = /^local:[^:]+:(.)/.exec(id)?.[1];
  return !mint ? null : mint === 'u' ? 'me' : 'team';
}

/** Who reads what is shared: on a graph for members only, "everyone" is its members. */
export const everyoneOn = (card: Pick<ServerCard, 'access'> | undefined) => (card?.access === 'private' ? 'All members' : 'Everyone');

/** Who something is added for. */
export type AddTo = 'everyone' | PrivateSpace;

/** The space whose own facts are kept in this layer, where they can be changed by hand (CONTRACTS §21). */
export const spaceKeeping = (layer: string): PrivateSpace | null => (layer === 'firm/crm' ? 'team' : /^user\/[^/]+\/crm$/.test(layer) ? 'me' : null);

/** How many facts are private to each space. */
export function privateCounts(facts: readonly { layer: string }[]): Record<PrivateSpace, number> {
  const n = { team: 0, me: 0 };
  for (const f of facts) {
    const space = spaceOfLayer(f.layer);
    if (space) n[space]++;
  }
  return n;
}
