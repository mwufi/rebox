/**
 * Copying entries between a list of one's own and the team's shortlist, in either direction. Only
 * entries are copied, never what either side says about them, and neither list follows the other.
 */
import { useState, type FormEvent, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import type { EntityRef } from '../api';
import { spaceOfId } from '../lib/audience';
import { displayName, kindLabel, plural, titled } from '../lib/format';
import { addMany, createList, holds, useLists, type MyList } from '../lib/lists';
import { useSession } from '../lib/session';
import { Avatar, Button, Checkbox, Dialog, Input, Labeled, Select, toast } from '../ui';
import type { Card } from './client';
import { attempt, ready, spacePath, useSpace } from './space';

const NEW = 'new';

function CopyDialog({ title, about, entries, left, targets, target, onTarget, newLabel, extra, blocked, onClose, onCopy }: {
  title: string;
  about: string;
  entries: EntityRef[];
  /** Says what cannot be copied, and why. */
  left?: ReactNode;
  /** Where to; a new one is always the first choice when it is allowed. */
  targets: { value: string; label: string }[];
  target: string;
  onTarget: (value: string) => void;
  newLabel: string;
  extra?: ReactNode;
  /** Why nothing can be copied at all. */
  blocked?: string | false;
  onClose: () => void;
  /** Answers whether it worked. */
  onCopy: (ids: string[], name: string) => Promise<boolean>;
}) {
  const [off, setOff] = useState<ReadonlySet<string>>(new Set());
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const chosen = entries.filter((e) => !off.has(e.id));
  const flip = (id: string) => {
    const next = new Set(off);
    if (!next.delete(id)) next.add(id);
    setOff(next);
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || !chosen.length || (target === NEW && !name.trim())) return;
    setBusy(true);
    if (await onCopy(chosen.map((c) => c.id), name.trim())) onClose();
    else setBusy(false);
  };
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()} title={title} width={460}>
      <form className="crm-form" onSubmit={submit}>
        <p>{about}</p>
        {blocked ? (
          <p role="note">{blocked}</p>
        ) : (
          <>
            {extra}
            {targets.length > 1 && <Labeled label="Copy to">{(id) => <Select id={id} label="Copy to" value={target} onChange={onTarget} options={targets} />}</Labeled>}
            {target === NEW && <Labeled label={newLabel}>{(id) => <Input id={id} value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />}</Labeled>}
            <ul className="crm-copy" aria-label="Entries to copy">
              {entries.map((e) => (
                <li key={e.id}>
                  <Checkbox checked={!off.has(e.id)} label={`Copy ${displayName(e)}`} onChange={() => flip(e.id)} />
                  <Avatar entity={e} size={20} />
                  <span>{displayName(e)}</span>
                </li>
              ))}
            </ul>
          </>
        )}
        {left && <p className="muted">{left}</p>}
        <div className="dialog-actions">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={Boolean(blocked) || busy || !chosen.length || (target === NEW && !name.trim())}>
            {chosen.length ? `Copy ${plural(chosen.length, 'entry', 'entries')}` : 'Copy'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

const once = (cards: Card[]) => [...new Map(cards.map((c) => [c.entity.id, c.entity])).values()];

/** From the team's shortlist to a list of one's own, which can then be reviewed and shared by link. */
export function CopyToMine({ cards, onClose }: { cards: Card[]; onClose: () => void }) {
  const { server } = useSession();
  const navigate = useNavigate();
  const { shelves, lists, loading } = useLists();
  const [target, setTarget] = useState(NEW);
  const all = once(cards);
  const entries = all.filter((e) => spaceOfId(e.id) === null);
  const shelf = shelves.find((s) => s.server.key === server.key);
  const mine = lists.filter((l) => l.shelf.server.key === server.key);
  const copy = async (ids: string[], name: string) => {
    try {
      const list = target === NEW ? await createList(shelf!, name) : mine.find((l) => l.id === target)!;
      const fresh = ids.filter((id) => !holds(list, { server: server.key, id }));
      await addMany(list, fresh);
      toast(fresh.length ? `${plural(fresh.length, 'entry', 'entries')} copied to ${list.name}` : `Already in ${list.name}`, {
        action: { label: 'Open', onClick: () => navigate(`/lists/${encodeURIComponent(list.id)}`) },
      });
      return true;
    } catch (e) {
      toast(`Not copied. ${(e as Error).message}`, { tone: 'error' });
      return false;
    }
  };
  return (
    <CopyDialog
      title="Copy to a list of your own"
      about="Only the entries are copied. Status, assignee, tasks and notes stay with the team. Your list is private until you share it."
      entries={entries}
      left={entries.length < all.length && `${plural(all.length - entries.length, 'entry', 'entries')} only your team can see will stay here.`}
      targets={[{ value: NEW, label: 'A new list' }, ...mine.map((l) => ({ value: l.id, label: l.name }))]}
      target={target}
      onTarget={setTarget}
      newLabel="List name"
      blocked={!entries.length ? 'There is no public entry to copy.' : !loading && !shelf && 'Sign in to keep lists.'}
      onClose={onClose}
      onCopy={copy}
    />
  );
}

/** From a list of one's own to the team: the list itself stays as private as it was. */
export function CopyToTeam({ list, onClose }: { list: MyList; onClose: () => void }) {
  const { server } = useSession();
  const navigate = useNavigate();
  const space = useSpace('team');
  // What is private to the person, or lives on another graph, is not the team's to see.
  const can = list.items.filter((i) => i.server === server.key && spaceOfId(i.id) !== 'me');
  const kinds = [...new Set(can.map((i) => i.kind))];
  const [kind, setKind] = useState(kinds[0] ?? '');
  const [picked, setTarget] = useState<string | null>(null);
  if (!ready(space)) return null;
  const there = space.pipelines.filter((p) => p.layout === 'list' && p.kind === kind);
  const targets = [...(space.can_manage ? [{ value: NEW, label: 'A new shortlist' }] : []), ...there.map((p) => ({ value: p.id, label: p.name }))];
  const target = targets.some((t) => t.value === picked) ? picked! : (targets[0]?.value ?? '');
  const entries = can.filter((i) => i.kind === kind).map(({ id, kind, name }): EntityRef => ({ id, kind, name }));
  const left = list.items.length - can.length;
  const copy = async (ids: string[], name: string) => {
    const made = await attempt(async () => {
      // The server takes 500 at a time.
      const first = target === NEW ? await space.crm.addShortlist({ name, kind, entities: ids.slice(0, 500) }) : null;
      const id = first?.pipeline.id ?? target;
      let added = first?.added ?? 0;
      for (let i = first ? 500 : 0; i < ids.length; i += 500) added += (await space.crm.addCards(id, ids.slice(i, i + 500))).added;
      return { id, added };
    });
    if (!made) return false;
    toast(made.added ? `${plural(made.added, 'entry', 'entries')} copied for your team` : 'All of them are there already');
    navigate(spacePath('team', `/p/${made.id}`));
    return true;
  };
  return (
    <CopyDialog
      key={kind}
      title="Copy to your team"
      about={`Your team can see and change the copy. ${list.name} stays yours: its name and your notes are not copied.`}
      entries={entries}
      left={left > 0 && `${plural(left, 'entry', 'entries')} private to you or from another graph will stay here.`}
      extra={kinds.length > 1 && <Labeled label="Entries">{(id) => <Select id={id} label="Entries" value={kind} onChange={setKind} options={kinds.map((k) => ({ value: k, label: titled(kindLabel(k)) }))} />}</Labeled>}
      targets={targets}
      target={target}
      onTarget={setTarget}
      newLabel="Shortlist name"
      blocked={!entries.length ? 'There is nothing here that your team can see.' : !targets.length && 'A steward of this graph sets up the team’s shortlists.'}
      onClose={onClose}
      onCopy={copy}
    />
  );
}
