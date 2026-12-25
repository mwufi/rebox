/** One-line notices above the page. */
import { useState } from 'react';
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
