/**
 * Saving a change to a card that someone else may be changing too. The change goes out with the
 * revision it was made from. When the server says the card has moved on, a change to something else
 * on it is sent again; a change to the same thing is shown to the person, who chooses.
 */
import { useState, type ReactNode } from 'react';
import { ApiError } from '../api';
import { displayName } from '../lib/format';
import { Button, Dialog, OptionTag } from '../ui';
import type { Board, Card, CardPatch, CrmClient, Pipeline } from './client';
import { moneyText } from './format';
import { attempt, useCrm } from './space';
import { FieldValue, PersonLabel } from './values';

/** What the person saw when they began: only the parts they changed. */
export type CardWas = Pick<CardPatch, 'stage' | 'title' | 'value' | 'owner' | 'values'>;

/** Someone else changed the same thing first. */
export class Stale extends Error {
  constructor(readonly now: Card) {
    super('This changed since you opened it.');
  }
}

const NONE = null;
/** The parts of a card that a patch sets, by name. */
function parts(patch: CardPatch, from: CardWas): Map<string, unknown> {
  const out = new Map<string, unknown>();
  for (const key of ['stage', 'title', 'value', 'owner'] as const) if (patch[key] !== undefined) out.set(key, from[key] ?? NONE);
  for (const id of Object.keys(patch.values ?? {})) out.set(`field:${id}`, from.values?.[id] ?? NONE);
  return out;
}
const asWas = (c: Card): CardWas => ({ stage: c.stage_id, title: c.title, value: c.value, owner: c.owner, values: c.values });
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Saves a change made from `was` (or from the card as given). Throws Stale when the same thing is something else by now. */
export async function saveCard(crm: Pick<CrmClient, 'updateCards'>, card: Card, patch: CardPatch, was: CardWas = {}): Promise<void> {
  const before = asWas(card);
  const base = parts(patch, { ...before, ...was, values: { ...before.values, ...was.values } });
  let now = card;
  for (let tries = 0; tries < 4; tries++) {
    const held = parts(patch, asWas(now));
    if ([...base].some(([key, value]) => !same(held.get(key), value))) break;
    try {
      // A server from before revisions keeps the last change, as it always did.
      await crm.updateCards([card.id], patch, now.revision ? { [card.id]: now.revision } : undefined);
      return;
    } catch (e) {
      const next = e instanceof ApiError && e.body?.error === 'stale' ? (e.body.cards as Card[] | undefined)?.find((c) => c.id === card.id) : undefined;
      if (!next) throw e;
      now = next;
    }
  }
  throw new Stale(now);
}

export type SaveCard = (card: Card, patch: CardPatch, was?: CardWas) => Promise<Error | undefined>;

/** `save` shows the change at once and answers with what went wrong, if anything; `conflict` is the question to put on the page. */
export function useSaveCard(pipeline: Pipeline | undefined, setBoard: (change: (b: Board) => Board) => void): { save: SaveCard; conflict: ReactNode } {
  const { crm } = useCrm();
  const [asked, setAsked] = useState<{ card: Card; patch: CardPatch } | null>(null);
  const save: SaveCard = async (card, patch, was) => {
    let failed: Error | undefined;
    await attempt(async () => {
      try {
        await saveCard(crm, card, patch, was);
      } catch (e) {
        failed = e as Error;
        if (!(e instanceof Stale)) throw e;
        setAsked({ card: e.now, patch });
      }
    });
    return failed;
  };
  const show: SaveCard = (card, patch, was) => {
    const { values, stage, before: _, ...rest } = patch;
    setBoard((b) => ({ ...b, cards: b.cards.map((c) => (c.id === card.id ? { ...c, ...rest, ...(stage && { stage_id: stage }), values: { ...c.values, ...values } } : c)) }));
    return save(card, patch, was ?? asWas(card));
  };
  return {
    save: show,
    conflict: asked && pipeline && <Conflict {...asked} pipeline={pipeline} onClose={() => setAsked(null)} onUse={() => void show(asked.card, asked.patch)} />,
  };
}

function Conflict({ card, patch, pipeline, onClose, onUse }: { card: Card; patch: CardPatch; pipeline: Pipeline; onClose: () => void; onUse: () => void }) {
  const { fields, currency } = useCrm();
  const theirs = parts(patch, asWas(card));
  const mine = parts(patch, patch);
  const shown = (key: string, value: unknown): ReactNode => {
    if (value === null) return <span className="muted">{key === 'owner' ? 'Nobody' : 'Empty'}</span>;
    if (key === 'owner') return <PersonLabel id={String(value)} />;
    if (key === 'value') return moneyText(Number(value), currency);
    if (key === 'stage') {
      const stage = pipeline.stages.find((s) => s.id === value);
      return stage ? <OptionTag option={{ id: stage.id, label: stage.name, color: stage.color }} /> : null;
    }
    const field = fields.find((f) => `field:${f.id}` === key);
    if (field?.type === 'entry' || field?.type === 'entries') return `${Array.isArray(value) ? value.length : 1} linked`;
    return field ? <FieldValue field={field} value={value} /> : String(value);
  };
  const names: Record<string, string> = { stage: 'Status', title: 'Title', value: 'Value', owner: 'Assignee' };
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={`${displayName(card.entity)} changed while you were editing`}
      actions={
        <>
          <Button variant="ghost" onClick={onClose}>
            Keep theirs
          </Button>
          <Button
            variant="primary"
            onClick={() => {
              onClose();
              onUse();
            }}
          >
            Use mine
          </Button>
        </>
      }
    >
      <div className="crm-conflict">
        <p>Someone else changed this first. Yours is not saved yet.</p>
        {[...mine].filter(([key, value]) => !same(value, theirs.get(key))).map(([key, value]) => (
          <dl key={key} aria-label={names[key] ?? fields.find((f) => `field:${f.id}` === key)?.name}>
            <div>
              <dt>{names[key] ?? fields.find((f) => `field:${f.id}` === key)?.name} now</dt>
              <dd>{shown(key, theirs.get(key))}</dd>
            </div>
            <div>
              <dt>Yours</dt>
              <dd>{shown(key, value)}</dd>
            </div>
          </dl>
        ))}
      </div>
    </Dialog>
  );
}
