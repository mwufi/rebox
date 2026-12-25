/** Who can see a graph, an entry or a fact, in the same words, icons and colours everywhere. */
import { Globe, Lock } from 'lucide-react';
import type { ServerCard } from '../api';
import { PRIVATE_NAME, everyoneOn, type PrivateSpace } from '../lib/audience';
import { useSession } from '../lib/session';
import { SpaceIcon } from '../ui';

export const accessName = (access: ServerCard['access'] | undefined) => (access === 'private' ? 'Members only' : access === 'public' ? 'Public' : null);

/** Who can open a graph. */
export function AccessIcon({ access, size = 13 }: { access: ServerCard['access'] | undefined; size?: number }) {
  if (!access) return null;
  const Icon = access === 'private' ? Lock : Globe;
  return <Icon size={size} aria-hidden />;
}

/** Who can see something: a private space in its colour, or everyone the graph lets in. */
export function Audience({ space }: { space: PrivateSpace | null }) {
  const { card } = useSession();
  return (
    <span className="space-tag" data-space={space ?? undefined}>
      {space ? <SpaceIcon space={space} size={13} /> : <AccessIcon access={card?.access} />}
      {space ? PRIVATE_NAME[space] : everyoneOn(card)}
    </span>
  );
}
