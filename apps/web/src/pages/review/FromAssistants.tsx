/** What assistants propose to this person (CONTRACTS §30): each line can be left out before the rest is approved. */
import { useState } from 'react';
import { ApiError, type EntityRef, type Proposal } from '../../api';
import { Audience } from '../../components/Audience';
import { Changes } from '../../components/Changes';
import { useMayEdit } from '../../components/EditFact';
import { kindLabel, relativeTime } from '../../lib/format';
import { clearCache, useApi } from '../../lib/hooks';
import type { useProposals } from '../../lib/proposals';
import { useSession } from '../../lib/session';
import { sentence } from '../../lib/signin';
import { Button, Checkbox, EmptyState, EntityChip, toast } from '../../ui';
import { linesOf, Why } from './Suggestions';

type Held = ReturnType<typeof useProposals>;
const nameOf = (e: Proposal['changes'][number]['subject']) => e.name ?? ('new' in e ? e.kind : e.id);

function SameName({ found }: { found: EntityRef[] }) {
  return (
    <p className="same-name">
      There is already {found.length > 1 ? `more than one ${kindLabel(found[0]!.kind, 1)}` : `a ${kindLabel(found[0]!.kind, 1)}`} with this name:{' '}
      {found.map((e) => (
        <EntityChip key={e.id} entity={e} />
      ))}
    </p>
  );
}

function Card({ proposal: p, onDecided }: { proposal: Proposal; onDecided: Held['change'] }) {
  const client = useApi();
  const { refresh } = useSession();
  const may = useMayEdit();
  const open = p.changes.flatMap((c, i) => (c.status === 'open' ? [i] : []));
  const [left, setLeft] = useState<ReadonlySet<number>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The lines the person was warned about: approving the same ones once more means yes. */
  const [warned, setWarned] = useState('');
  const picked = open.filter((i) => !left.has(i));
  const all = picked.length === open.length;

  const toggle = (i: number, on: boolean) => {
    const next = new Set(left);
    if (on) for (const n of [i, ...p.changes[i]!.needs]) next.delete(n);
    // What is about a new thing goes with it.
    else for (const n of open) if (n === i || p.changes[n]!.needs.includes(i)) next.add(n);
    setLeft(next);
    setError(null);
  };
  const act = async (run: () => Promise<Proposal>) => {
    setBusy(true);
    setError(null);
    try {
      const after = await run();
      clearCache();
      onDecided(after);
      refresh();
    } catch (err) {
      if (err instanceof ApiError && err.body?.error === 'taken_down') {
        setWarned(String(picked));
        setError(`${sentence(err).replace(/\.?$/, '.')} To add it anyway, approve again.`);
      } else setError(sentence(err));
    }
    setBusy(false);
  };
  const undo = (action: string) =>
    void client.undo(action).then(
      () => (clearCache(), toast('Undone')),
      (err: unknown) => toast(sentence(err), { tone: 'error' }),
    );
  const approve = () =>
    act(async () => {
      const { proposal, published, action } = await client.approveProposal(p.id, { changes: picked, ...(warned === String(picked) && { taken_down: true }) });
      toast(
        !published ? 'Sent to the stewards' : p.who === 'team' ? 'Added for the team' : p.who === 'me' ? 'Added for only you' : 'Published',
        action ? { action: { label: 'Undo', onClick: () => undo(action) } } : {},
      );
      return proposal;
    });
  /** With nothing chosen, it is the rest that is turned down. */
  const decline = () =>
    act(async () => {
      const after = await client.declineProposal(p.id, picked.length ? picked : open);
      toast('Declined');
      return after;
    });

  const lines = linesOf(p).flatMap((line, i) => {
    const c = p.changes[i]!;
    if (c.status !== 'open') return [];
    const what = [nameOf(c.subject), c.predicate.replaceAll('_', ' '), c.object && nameOf(c.object)].filter(Boolean).join(', ');
    return [{ ...line, mark: <Checkbox label={what} checked={!left.has(i)} disabled={busy} onChange={(on) => toggle(i, on)} /> }];
  });
  const approved = p.changes.filter((c) => c.status === 'approved').length;
  const declined = p.changes.filter((c) => c.status === 'declined').length;
  const already = [approved && `${approved} approved`, declined && `${declined} declined`].filter(Boolean).join(', ');
  return (
    <li aria-label={`From ${p.via}, ${p.id}`}>
      <div className="queue-main">
        <p className="queue-by">
          <b>{p.via}</b> <span className="muted">{relativeTime(p.created_at)}</span> <Audience space={p.who === 'everyone' ? null : p.who} />
        </p>
        <Why suggestion={p} />
        <div className="choosing">
          <Changes lines={lines} />
        </div>
        {Object.entries(p.same_name).map(([key, found]) => (
          <SameName key={key} found={found} />
        ))}
        {already && <p className="muted small">{already} already</p>}
        {p.who === 'everyone' && may === 'suggest' && <p className="muted small">What you approve goes to a steward next.</p>}
        {error && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
      </div>
      <div className="queue-actions">
        <Button disabled={busy} onClick={() => void decline()}>
          {!picked.length && open.length ? 'Decline the rest' : all ? 'Decline' : `Decline ${picked.length}`}
        </Button>
        <Button variant="primary" disabled={busy || !picked.length} onClick={() => void approve()}>
          {all || !picked.length ? (open.length > 1 ? 'Approve all' : 'Approve') : `Approve ${picked.length}`}
        </Button>
      </div>
    </li>
  );
}

export function FromAssistants({ held }: { held: Held }) {
  if (held.error) return <p className="settings-error">{sentence(held.error)}</p>;
  if (!held.proposals) return null;
  if (!held.proposals.length) return <EmptyState title="Nothing from your assistants" />;
  return (
    <ul className="queue">
      {held.proposals.map((p) => (
        <Card key={p.id} proposal={p} onDecided={held.change} />
      ))}
    </ul>
  );
}
