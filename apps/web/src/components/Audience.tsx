/** Who can see a graph, an entry or a fact, in the same words, icons and colours everywhere. */
import { ArrowUpRight, Globe, Lock } from 'lucide-react';
import type { EntityView, ServerCard } from '../api';
import { PRIVATE_NAME, PRIVATE_SAYS, everyoneOn, privateCounts, spaceOfId, type PrivateSpace } from '../lib/audience';
import { plural } from '../lib/format';
import { useSession } from '../lib/session';
import { Button, Popover, SpaceIcon } from '../ui';

export const accessName = (access: ServerCard['access'] | undefined) => (access === 'private' ? 'Members only' : access === 'public' ? 'Public' : null);

/** Who can open a graph. */
export function AccessIcon({ access, size = 13 }: { access: ServerCard['access'] | undefined; size?: number }) {
  if (!access) return null;
  const Icon = access === 'private' ? Lock : Globe;
  return <Icon size={size} aria-hidden />;
}

/** A private space by name, on its own paper. */
export function SpaceTag({ space, count }: { space: PrivateSpace; count?: number }) {
  return (
    <span className="space-tag" data-space={space}>
      <SpaceIcon space={space} size={13} />
      {PRIVATE_NAME[space]}
      {count !== undefined && <b>{count}</b>}
    </span>
  );
}

/** Who can see something: a private space on its paper, or everyone the graph lets in. */
export function Audience({ space }: { space: PrivateSpace | null }) {
  const { card } = useSession();
  if (space) return <SpaceTag space={space} />;
  return (
    <span className="space-tag">
      <AccessIcon access={card?.access} />
      {everyoneOn(card)}
    </span>
  );
}

/** Under an entry's name: who can see it, and how much of what is on the page only some can. */
export function EntryAudience({ view }: { view: EntityView }) {
  const { card, asEveryone, seeAs } = useSession();
  if (card?.you.role !== 'user' || asEveryone) return null;
  const own = spaceOfId(view.id);
  const n = privateCounts([...view.facts, ...view.incoming]);
  const everyone = everyoneOn(card);
  return (
    <Popover
      label="Who can see this"
      width={320}
      trigger={
        <button type="button" className="entry-audience">
          {own ? (
            <span className="space-tag" data-space={own}>
              <SpaceIcon space={own} size={13} />
              {PRIVATE_SAYS[own]}
            </span>
          ) : (
            <Audience space={null} />
          )}
          {!own && n.team > 0 && <SpaceTag space="team" count={n.team} />}
          {own !== 'me' && n.me > 0 && <SpaceTag space="me" count={n.me} />}
        </button>
      }
    >
      {(close) => (
        <div className="who">
          <dl>
            <div>
              <dt>
                <Audience space={null} />
              </dt>
              <dd>{own ? 'Cannot see it, nor find it by its name' : card.access === 'private' ? `Whoever is a member of ${card.name}` : 'Anybody on the internet, without signing in'}</dd>
            </div>
            {own !== 'me' && card.you.can?.team && (
              <div>
                <dt>
                  <SpaceTag space="team" />
                </dt>
                <dd>{own ? 'You and the other editors' : `${n.team ? plural(n.team, 'more fact') : 'No facts of its own yet'}, for you and the other editors`}</dd>
              </div>
            )}
            <div>
              <dt>
                <SpaceTag space="me" />
              </dt>
              <dd>{own === 'me' ? 'Nobody but you' : n.me ? `${plural(n.me, 'more fact')} nobody but you can see` : 'Nothing you keep to yourself yet'}</dd>
            </div>
          </dl>
          {!own && (
            <Button
              size="sm"
              icon={<ArrowUpRight size={14} />}
              onClick={() => {
                close();
                seeAs(true);
              }}
            >
              {everyone === 'Everyone' ? 'See what everyone sees' : 'See what all members see'}
            </Button>
          )}
        </div>
      )}
    </Popover>
  );
}

/** Above every page while the graph is shown as everyone sees it. */
export function SeeingNotice() {
  const { card, server, asEveryone, seeAs } = useSession();
  if (!asEveryone) return null;
  return (
    <div className="seeing" role="status">
      <AccessIcon access={card?.access ?? server.access} size={15} />
      <span>
        {(card?.access ?? server.access) === 'private' ? 'This is what every member sees.' : 'This is what everyone on the internet sees.'} Nothing from your team or you is shown.
      </span>
      <Button size="sm" className="seeing-stop" onClick={() => seeAs(false)}>
        Back to my view
      </Button>
    </div>
  );
}
