import { EntryMark } from './EntryMark';
import { User, Users } from 'lucide-react';
import { useState, type CSSProperties } from 'react';
import { Link } from 'react-router-dom';
import type { EntityRef } from '../api';
import { PRIVATE_SAYS, spaceOfId, type PrivateSpace } from '../lib/audience';
import { avatarOf, displayName, initials } from '../lib/format';

type Pictured = Pick<EntityRef, 'id' | 'kind' | 'name'> & { avatar?: string | null; facts?: { predicate: string; value: unknown }[] };

/** Some hosts answer with a single empty pixel when they have no picture. */
export const isBlank = (img: HTMLImageElement) => img.naturalWidth === 1 && img.naturalHeight === 1;

/** An entry's picture, with a stable local fallback for people and works. */
export function Avatar({ entity, size = 24, className }: { entity: Pictured; size?: number; className?: string }) {
  const src = avatarOf(entity);
  const [broken, setBroken] = useState(false);
  const [shape, setShape] = useState<'square' | 'tall' | null>(null);
  const cover = entity.kind === 'book' || entity.kind === 'poem';
  const portrait = entity.kind === 'person' || entity.kind === 'author';
  const style = { width: size, height: size, fontSize: Math.max(9, Math.round(size * 0.4)) } as CSSProperties;
  return (
    <span className={`avatar${shape === 'tall' ? ' tall' : ''} ${className ?? ''}`} data-kind={entity.kind} data-empty={!src || broken || !shape || undefined} style={style} aria-hidden="true">
      {!shape && (portrait || cover ? <EntryMark id={entity.id} cover={cover} /> : initials(displayName(entity)))}
      {src && !broken && (
        <img
          src={src}
          alt=""
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => {
            setBroken(true);
            setShape(null);
          }}
          onLoad={(e) => (isBlank(e.currentTarget) ? setBroken(true) : setShape(e.currentTarget.naturalHeight > e.currentTarget.naturalWidth * 1.25 ? 'tall' : 'square'))}
        />
      )}
    </span>
  );
}

export function SpaceIcon({ space, size = 14 }: { space: PrivateSpace; size?: number }) {
  const Icon = space === 'team' ? Users : User;
  return <Icon size={size} aria-hidden />;
}

/** After the name of an entry that not everyone can see. Nothing for the rest. */
export function PrivateMark({ id, size = 13 }: { id: string; size?: number }) {
  const space = spaceOfId(id);
  if (!space) return null;
  return (
    <span className="private-mark" data-space={space} role="img" aria-label={PRIVATE_SAYS[space]} title={PRIVATE_SAYS[space]}>
      <SpaceIcon space={space} size={size} />
    </span>
  );
}

/** A link to an entry: picture and name, on one line. */
export function EntityChip({
  entity,
  size = 20,
  tabIndex,
  href,
  picture = 'always',
}: {
  entity: Pictured;
  size?: number;
  tabIndex?: number;
  href?: string;
  /** `own` leaves out the initials when the entry has no picture. */
  picture?: 'always' | 'own';
}) {
  return (
    <Link to={href ?? `/e/${encodeURIComponent(entity.id)}`} className="entity-chip" tabIndex={tabIndex}>
      {(picture === 'always' || avatarOf(entity)) && <Avatar entity={entity} size={size} />}
      <span className="entity-name">{displayName(entity)}</span>
      <PrivateMark id={entity.id} />
    </Link>
  );
}

/** The colours an option can have. */
export const OPTION_COLORS = ['slate', 'blue', 'violet', 'pink', 'red', 'orange', 'amber', 'green', 'teal'] as const;
export type OptionColor = (typeof OPTION_COLORS)[number];

export interface Option {
  id: string;
  label: string;
  color?: OptionColor;
}

export function OptionTag({ option }: { option: Option }) {
  return (
    <span className="option" data-color={option.color ?? 'slate'}>
      {option.label}
    </span>
  );
}
