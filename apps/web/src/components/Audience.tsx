/** Who can see a graph, an entry or a fact, in the same words, icons and colours everywhere. */
import { Globe, Lock } from 'lucide-react';
import { useId } from 'react';
import type { ServerCard } from '../api';
import { PRIVATE_NAME, everyoneOn, type AddTo, type PrivateSpace } from '../lib/audience';
import { useSession } from '../lib/session';
import { SpaceIcon } from '../ui';

export const accessName = (access: ServerCard['access'] | undefined) => (access === 'private' ? 'Members only' : access === 'public' ? 'Public' : null);

/** Who can open a graph. */
export function AccessIcon({ access, size = 13 }: { access: ServerCard['access'] | undefined; size?: number }) {
  if (!access) return null;
  const Icon = access === 'private' ? Lock : Globe;
  return <Icon size={size} aria-hidden />;
}

/** Who can see something: a private space in its colour, or everyone the graph lets in (`on`: another graph than the open one). */
export function Audience({ space, on, label }: { space: PrivateSpace | null; on?: ServerCard; label?: string }) {
  const session = useSession();
  const card = on ?? session.card;
  return (
    <span className="space-tag" data-space={space ?? undefined}>
      {space ? <SpaceIcon space={space} size={13} /> : <AccessIcon access={card?.access} />}
      {label ?? (space ? PRIVATE_NAME[space] : everyoneOn(card))}
    </span>
  );
}

/** Chooses who will see what is being added. Nothing to choose, nothing shown. */
export function AudiencePicker({ value, options, onChange, card }: { card?: ServerCard; value: AddTo; options: AddTo[]; onChange: (to: AddTo) => void }) {
  const label = useId();
  const name = useId();
  if (options.length < 2) return null;
  return (
    <div className="labeled" role="radiogroup" aria-labelledby={label}>
      <span className="labeled-name" id={label}>
        Who can see it
      </span>
      <div className="audiences">
        {options.map((to) => (
          <label key={to} data-space={to === 'everyone' ? undefined : to}>
            <input type="radio" name={name} checked={to === value} onChange={() => onChange(to)} />
            <Audience space={to === 'everyone' ? null : to} on={card} />
          </label>
        ))}
      </div>
    </div>
  );
}
