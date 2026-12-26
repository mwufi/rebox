/**
 * Sending chosen facts about an entry to a public graph this one follows (CONTRACTS §28). It shows what
 * would leave, who sees it today and what the other graph says now; nothing is ticked beforehand.
 */
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import type { EntityRef, Offer, SentFact, SentFacts, Upstream } from '../api';
import { spaceOfLayer } from '../lib/audience';
import { labelOf, type PredicateIndex } from '../lib/facts';
import { displayName, edgeProps, factWhen, formatText, kindLabel, plural, relativeTime, valueText } from '../lib/format';
import { clearCache, useApi, usePredicates } from '../lib/hooks';
import { useLoad } from '../lib/load';
import { sentence } from '../lib/signin';
import { Button, Checkbox, Dialog, Input, Labeled, toast } from '../ui';
import { Audience } from './Audience';

type Said = Pick<SentFact, 'predicate' | 'value' | 'object' | 'valid_from' | 'valid_to'>;

/** What a fact says, without its field: "Acme · CEO · 2020 –". */
function wording(f: Said, preds: PredicateIndex): string {
  const what = f.object ? [displayName(f.object), edgeProps(f.value)] : [formatText(preds.get(f.predicate)?.meta, f.value) ?? valueText(f.value)];
  return [...what, factWhen(f).text].filter(Boolean).join(' · ');
}

const WHY = (o: Offer, name: string): string | null => {
  if (o.waiting) return 'Already sent, waiting for review';
  if (o.why === 'no_field') return `${name} has no such field`;
  if (o.why === 'no_object') return `${o.object ? displayName(o.object) : 'What it links to'} is not on ${name} yet`;
  return null;
};

function OfferRow({ offer, name, ticked, locked, onTick }: { offer: Offer; name: string; ticked: boolean; locked: boolean; onTick: (on: boolean) => void }) {
  const { byId } = usePredicates();
  const why = WHY(offer, name);
  const label = labelOf(offer.predicate, byId);
  const says = wording(offer, byId);
  const removes = offer.op === 'remove';
  const now = offer.now && wording({ ...offer, ...offer.now }, byId);
  return (
    <li data-off={why ? true : undefined}>
      <Checkbox label={`${removes ? 'Remove ' : ''}${label}: ${says}`} checked={ticked} disabled={!!why || locked} onChange={onTick} />
      <span className="send-fact">
        <span className="muted">{label}</span>
        {removes ? <s>{says}</s> : <b>{says}</b>}
        {now && <span className="muted">{`Now: ${now}`}</span>}
        {removes && <span className="muted">You say this is wrong</span>}
        {why && <span className="muted">{why}</span>}
      </span>
      {!removes && <Audience space={spaceOfLayer(offer.layer ?? '')} />}
    </li>
  );
}

const STATUS: Record<SentFacts['status'], string> = {
  sending: 'No answer came',
  waiting: 'Waiting for review',
  published: 'Published',
  accepted: 'Accepted',
  declined: 'Declined',
  withdrawn: 'Taken back',
  lost: 'Out of sight for the key used now',
};

/** One thing that was sent, and what became of it. `entry`: name what it was about. */
export function SentRow({ sent, entry, onWithdraw }: { sent: SentFacts; entry?: boolean; onWithdraw?: () => void }) {
  const { byId } = usePredicates();
  const said = sent.facts.map((f) => `${f.op === 'remove' ? 'Not ' : ''}${labelOf(f.predicate, byId)}: ${wording(f, byId)}`).join('; ');
  return (
    <li>
      <span className="send-fact">
        {entry && (
          <Link className="text-link" to={`/e/${encodeURIComponent(sent.entity.id)}`}>
            {displayName(sent.entity)}
          </Link>
        )}
        <span className="sent-said">{said}</span>
        <span className="muted">
          {STATUS[sent.status]}
          {sent.reason ? `: “${sent.reason}”` : ''} · {sent.by.name ?? sent.by.id}, {relativeTime(sent.at)}
        </span>
      </span>
      {onWithdraw && sent.status === 'waiting' && (
        <Button size="sm" onClick={onWithdraw}>
          Take back
        </Button>
      )}
    </li>
  );
}

export function SendTo({ entity, to, onClose }: { entity: Pick<EntityRef, 'id' | 'kind' | 'name'>; to: Upstream; onClose: () => void }) {
  const client = useApi();
  const { data, error: failed, reload } = useLoad((c, signal) => c.offers(to.id, entity.id, { signal }));
  const before = useLoad((c, signal) => c.sentTo(to.id, { entity: entity.id }, { signal }));
  const [ticks, setTicks] = useState<ReadonlySet<string>>(new Set());
  const [note, setNote] = useState('');
  const [source, setSource] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const title = `Send to ${to.name}`;
  if (!data)
    return (
      <Dialog open onOpenChange={onClose} title={title}>
        {failed ? (
          <p className="field-error" role="alert">
            {failed}
          </p>
        ) : (
          <p className="muted">Comparing with {to.name}</p>
        )}
      </Dialog>
    );

  const fresh = !data.page;
  const sendable = data.offers.filter((o) => !WHY(o, to.name));
  // A new entry cannot go without its name, so once anything of it is sent the name goes along.
  const naming = fresh ? sendable.find((o) => o.predicate === 'name' && o.op === 'set') : undefined;
  const picked = sendable.filter((o) => ticks.has(o.key));
  const chosen = naming && picked.length && !picked.includes(naming) ? [naming, ...picked] : picked;
  const hidden = chosen.filter((o) => o.layer && spaceOfLayer(o.layer));
  const suggests = data.as === 'suggest';
  const blocked = data.why === 'no_kind' ? `${to.name} has no ${kindLabel(entity.kind)}, so this entry stays here.` : !data.as ? `The key for ${to.name} does not work any more. An owner can set a new one in Settings.` : null;

  const again = async (what: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await what();
      clearCache();
      return true;
    } catch (err) {
      setError(sentence(err));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const sent = await again(() => client.send(to.id, { entity: data.entity.id, keys: chosen.map((o) => o.key), as: data.as!, note: note.trim() || null, source: source.trim() || null }));
    if (sent) {
      toast(suggests ? `Sent. A steward of ${to.name} decides` : `Published on ${to.name}`);
      onClose();
      return;
    }
    // What was shown may be out of date; the message says what happened.
    await Promise.all([reload(), before.reload()]);
  };
  const withdraw = async (s: SentFacts) => {
    await again(() => client.withdrawSent(to.id, s.id));
    await Promise.all([reload(), before.reload()]);
  };

  return (
    <Dialog open onOpenChange={onClose} title={title} width={520}>
      <form className="edit-form" onSubmit={(e) => void submit(e)}>
        {blocked ? (
          <p>{blocked}</p>
        ) : data.offers.length === 0 ? (
          <p>
            {to.name} already says everything you know about {displayName(data.entity)}.
          </p>
        ) : (
          <>
            <p>
              {fresh ? `${displayName(data.entity)} is not on ${to.name} yet, so it goes as a new entry. ` : ''}
              {suggests ? 'Pick what to suggest. A steward there reviews it first.' : 'Pick what to publish. It counts there at once.'}
            </p>
            <ul className="send-rows" aria-label="What can be sent">
              {data.offers.map((o) => (
                <OfferRow
                  key={o.key}
                  offer={o}
                  name={to.name}
                  ticked={chosen.includes(o)}
                  locked={o === naming && picked.some((p) => p !== o)}
                  onTick={(on) =>
                    setTicks((t) => {
                      const next = new Set(t);
                      if (on) next.add(o.key);
                      else next.delete(o.key);
                      return next;
                    })
                  }
                />
              ))}
            </ul>
            <Labeled label={suggests ? 'Source, or explain in the note' : 'Source, if there is one'}>
              {(id) => <Input id={id} inputMode="url" autoComplete="off" placeholder="https://" value={source} onChange={(e) => setSource(e.target.value)} />}
            </Labeled>
            <Labeled label="Note, which people there can read">{(id) => <Input id={id} maxLength={1000} autoComplete="off" value={note} onChange={(e) => setNote(e.target.value)} />}</Labeled>
            {hidden.length > 0 && (
              <p className="send-warning">
                {chosen.length === 1 ? 'This fact is' : plural(hidden.length, 'of these facts is', 'of these facts are')} private today. {suggests ? 'Once accepted' : 'Once sent'}, anyone can read {hidden.length === 1 ? 'it' : 'them'} there.
              </p>
            )}
          </>
        )}
        {error && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
        {!blocked && data.offers.length > 0 && (
          <div className="edit-actions">
            <Button type="submit" variant="primary" disabled={busy || !chosen.length || (suggests && !note.trim() && !source.trim())}>
              {suggests ? 'Suggest' : 'Publish'} {chosen.length ? plural(chosen.length, 'fact') : ''}
            </Button>
          </div>
        )}
      </form>
      {!!before.data?.sent.length && (
        <section className="sent-before">
          <h3>Sent before</h3>
          <ul className="sent-rows" aria-label="Sent before">
            {before.data.sent.map((s) => (
              <SentRow key={s.id} sent={s} onWithdraw={() => void withdraw(s)} />
            ))}
          </ul>
        </section>
      )}
    </Dialog>
  );
}
