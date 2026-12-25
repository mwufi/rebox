/**
 * The lens: whose eyes a graph is seen with. `me` is the person's own view, with every layer they may
 * read; `team` leaves out what only they can see; `everyone` leaves out the team's too. What a lens
 * hides is never sent: on a public graph `everyone` leaves the token out, and otherwise the server
 * is asked to answer as those people are answered (CONTRACTS §15).
 *
 * Kept for the browser tab only, so a new tab is always yourself.
 */
import type { ServerCard } from '../api';

export type Lens = 'me' | 'team' | 'everyone';

const KEY = 'rebox.see';

interface Kept {
  server: string;
  lens: Lens;
  /** Whether there is a team to look as: seen as everyone, the server no longer says. */
  team: boolean;
}

function kept(server: string): Kept | null {
  try {
    const k = JSON.parse(window.sessionStorage.getItem(KEY) ?? 'null') as Kept | null;
    return k?.server === server && (k.lens === 'team' || k.lens === 'everyone') ? k : null;
  } catch {
    return null;
  }
}

export const lensOn = (server: string): Lens => kept(server)?.lens ?? 'me';
export const hadTeam = (server: string): boolean => kept(server)?.team ?? false;

export function keepLens(server: string, lens: Lens, team = false) {
  try {
    if (lens === 'me') window.sessionStorage.removeItem(KEY);
    else window.sessionStorage.setItem(KEY, JSON.stringify({ server, lens, team } satisfies Kept));
  } catch {
    // Without storage the lens lasts until the page is loaded again.
  }
}

/** Whether a card is the answer to this lens. A graph from before it could do this answers as the person. */
export const answersAs = (card: ServerCard, lens: Lens) =>
  lens === 'me' || (lens === 'everyone' ? card.you.role === 'anonymous' : card.you.seeing === 'team');
