/** One-line notices above the page. */
import { useState } from 'react';
import type { Missed } from '../lib/lists';
import { hostLabel } from '../lib/servers';
import { useSession } from '../lib/session';
import { dismissMove, lastMove } from '../lib/trust';

/** Shown after the explorer followed a server to its new address. */
export function MovedNotice() {
  const { server } = useSession();
  const [move, setMove] = useState(lastMove);
  if (!move || move.to !== server.key) return null;
  return (
    <div className="wrap">
      <p className="notice moved-notice" role="status">
        <span>
          {move.name ?? 'This graph'} moved from {move.from} to {move.to}. Your saved address{server.token ? ' and sign-in' : ''} now point here.
        </span>
        <button
          type="button"
          className="btn ghost sm"
          onClick={() => {
            dismissMove();
            setMove(null);
          }}
        >
          Dismiss
        </button>
      </p>
    </div>
  );
}

/** Shown while a public graph is read as a visitor because it refused the saved token. */
export function StaleNotice() {
  const { server, card, stale, signOut } = useSession();
  if (!stale) return null;
  const name = card?.name ?? server.name ?? 'This graph';
  return (
    <div className="wrap">
      <p className="notice moved-notice" role="status">
        <span>{name} no longer accepts your sign-in, so you are reading it as a visitor. Sign in again to see what your account can see.</span>
        <button type="button" className="btn ghost sm" onClick={signOut}>
          Forget the sign-in
        </button>
      </p>
    </div>
  );
}

const WHY: Record<Missed['why'], string> = {
  unreachable: 'did not answer',
  denied: 'no longer accepts your sign-in',
  changed: 'no longer proves it is the graph you signed in to',
};

/** On the Lists page: the signed-in graphs whose lists are missing, and why. */
export function MissedShelves({ missed }: { missed: Missed[] }) {
  if (missed.length === 0) return null;
  return (
    <ul className="notice quiet missed-shelves" role="status">
      {missed.map(({ server, why }) => (
        <li key={server.key}>
          {server.name ?? hostLabel(server, window.location.host)} {WHY[why]}, so the lists kept there are not shown. They are still there.
        </li>
      ))}
    </ul>
  );
}
