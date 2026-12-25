/**
 * The lens: seeing a graph as yourself, as your team, or as everyone it lets in. It is always in the
 * frame, and an entry says in the same order how much each of them adds. Pointing at one lights up
 * what it adds to the page; choosing it leaves out the rest.
 */
import { useEffect, type FocusEvent, type PointerEvent } from 'react';
import type { EntityView, ServerCard } from '../api';
import { PRIVATE_SAYS, everyoneOn, privateCounts, spaceOfId } from '../lib/audience';
import { plural } from '../lib/format';
import type { Lens } from '../lib/see';
import { useSession } from '../lib/session';
import { Button, EmptyState, SpaceIcon, Tooltip } from '../ui';
import { AccessIcon } from './Audience';

/** Everyone, as people one can say something about. */
const peopleOn = (card: ServerCard | undefined) => (card?.access === 'private' ? 'all members' : 'visitors');
const nameOf = (lens: Lens, card: ServerCard | undefined) => (lens === 'everyone' ? everyoneOn(card) : lens === 'team' ? 'Team' : 'You');

function LensIcon({ lens, size = 13 }: { lens: Lens; size?: number }) {
  const { card } = useSession();
  return lens === 'everyone' ? <AccessIcon access={card?.access} size={size} /> : <SpaceIcon space={lens} size={size} />;
}

const light = (lens: Lens | null) => {
  if (lens) document.documentElement.dataset.lit = lens;
  else delete document.documentElement.dataset.lit;
};
const lights = (lens: Lens) => ({
  // A finger does not point before it presses.
  onPointerEnter: (e: PointerEvent) => e.pointerType !== 'touch' && light(lens),
  onPointerLeave: () => light(null),
  onFocus: (e: FocusEvent) => e.target.matches(':focus-visible') && light(lens),
  onBlur: () => light(null),
});

/** In the frame, over everything it changes. */
export function LensSwitch() {
  const { card, lens, lenses, look } = useSession();
  useEffect(() => () => light(null), []);
  if (lenses.length === 0) return null;
  return (
    <div className="lens" role="group" aria-label="View as">
      {lenses.map((l) => (
        <Tooltip key={l} label={l === 'me' ? 'Your own view: all you may see' : l === 'team' ? 'See what your team sees' : `See what ${peopleOn(card)} see`}>
          <button type="button" aria-pressed={l === lens} {...lights(l)} onClick={() => void look(l)}>
            <LensIcon lens={l} size={12} />
            {nameOf(l, card)}
          </button>
        </Tooltip>
      ))}
    </div>
  );
}

/** Under an entry's name: how many facts each audience adds to the page. What the lens leaves out is dimmed. */
export function EntryLens({ view }: { view: EntityView }) {
  const { card, lens, lenses, look } = useSession();
  if (lenses.length === 0) return null;
  const own = spaceOfId(view.id);
  const facts = [...view.facts, ...view.incoming];
  const n = privateCounts(facts);
  const count = { ...n, everyone: facts.length - n.team - n.me };
  const says = (l: Lens) =>
    lenses.indexOf(l) > lenses.indexOf(lens)
      ? `${l === 'me' ? 'What only you can see' : "Your team's facts"} left out. Click to see them`
      : l === 'everyone'
        ? `${plural(count.everyone, 'fact')} ${card?.access === 'private' ? `every member of ${card.name}` : 'anybody on the internet'} can see`
        : `${plural(count[l], 'fact')} ${l === 'team' ? 'only your team' : 'only you'} can see`;
  return (
    <div className="entry-lens" role="group" aria-label="Who can see this">
      {own && (
        <span className="space-tag" data-space={own}>
          <SpaceIcon space={own} size={13} />
          {PRIVATE_SAYS[own]}
        </span>
      )}
      {lenses
        .filter((l) => (own ? l === 'me' && own === 'team' && count.me > 0 : l === 'everyone' || lenses.indexOf(l) > lenses.indexOf(lens) || count[l] > 0))
        .map((l) => (
          <Tooltip key={l} label={says(l)}>
            <button
              type="button"
              className="space-tag"
              data-space={l === 'everyone' ? undefined : l}
              data-out={lenses.indexOf(l) > lenses.indexOf(lens) || undefined}
              {...lights(l)}
              onClick={() => void look(l)}
            >
              <LensIcon lens={l} />
              {l === 'me' ? 'Only me' : nameOf(l, card)}
              {lenses.indexOf(l) <= lenses.indexOf(lens) && <b>{count[l]}</b>}
            </button>
          </Tooltip>
        ))}
    </div>
  );
}

/** At the foot of every page while the graph is not seen as oneself. */
export function LensNotice() {
  const { card, lens, look } = useSession();
  if (lens === 'me') return null;
  return (
    <div className="seeing" role="status">
      <LensIcon lens={lens} size={15} />
      <span>You see what {lens === 'team' ? 'your team sees' : `${peopleOn(card)} see`}</span>
      <Button size="sm" className="seeing-stop" onClick={() => void look('me')}>
        Back to my view
      </Button>
    </div>
  );
}

/** In place of an entry that the people whose eyes are borrowed cannot see. */
export function HiddenEntry() {
  const { card, lens, look } = useSession();
  return (
    <EmptyState
      title={`${lens === 'team' ? 'Your team' : card?.access === 'private' ? 'Members' : 'Visitors'} cannot see this entry`}
      icon={<LensIcon lens={lens} size={28} />}
      action={
        <Button variant="primary" onClick={() => void look('me')}>
          Back to my view
        </Button>
      }
    >
      To them there is nothing at this address.
    </EmptyState>
  );
}
