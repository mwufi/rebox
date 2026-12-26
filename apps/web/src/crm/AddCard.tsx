/** Adding to a pipeline: find or name it, then stage, owner, value, a first note and a reminder, in one go. */
import { useState, type FormEvent } from 'react';
import type { EntityRef } from '../api';
import { displayName, kindLabel, oneKind } from '../lib/format';
import { Avatar, Button, ButtonLink, Dialog, Input, Labeled, Select, TextArea, toast } from '../ui';
import { FindEntry, readNew } from './FindEntry';
import { parseAmount } from './format';
import { attempt, personName, spacePath, useCrm, useLoaded, useMe } from './space';
import { DuePicker } from './Tasks';

export function AddCard({ pipeline: id, stage: startStage, entity: given, onClose, onAdded }: {
  pipeline: string;
  stage?: string;
  /** Already chosen, when adding from an entry's page. */
  entity?: EntityRef;
  onClose: () => void;
  onAdded?: (card: string) => void;
}) {
  const { crm, pipelines, people, space, fields } = useCrm();
  const me = useMe();
  const pipeline = pipelines.find((p) => p.id === id)!;
  const [entity, setEntity] = useState<EntityRef | null>(given ?? null);
  const [text, setText] = useState('');
  const [stage, setStage] = useState(startStage ?? pipeline.stages[0]!.id);
  const [owner, setOwner] = useState(me);
  const [value, setValue] = useState('');
  const [note, setNote] = useState('');
  const [remind, setRemind] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const chosen = entity !== null || text !== '';
  const known = useLoaded(entity && `${space}:entry:${entity.id}`, (signal) => crm.entry(entity!.id, signal)).data;
  /** Its card here already: a second one is for another round, not a mistake. */
  const there = known?.cards.find((c) => c.pipeline_id === id);
  /** On a shortlist an entry is there once, and the first note is the one everybody sees in its row. */
  const list = pipeline.layout === 'list';
  const noteField = list ? fields.find((f) => f.pipeline_id === id && f.type === 'text') : undefined;
  const amount = value.trim() ? parseAmount(value) : undefined;

  const add = async () => {
    let target = entity?.id;
    if (!target) {
      const entry = await crm.addEntry({ kind: pipeline.kind, ...readNew(text, pipeline.kind) });
      const card = entry.created ? undefined : (await crm.entry(entry.id)).cards.find((c) => c.pipeline_id === id);
      if (card) return setEntity(card.entity);
      target = entry.id;
    }
    const card = await crm.addCard(id, { entity: target, stage, owner, ...(amount ? { value: amount } : {}), ...(noteField && note.trim() ? { values: { [noteField.id]: note.trim() } } : {}) });
    if (note.trim() && !noteField) await crm.addNote({ body: note, entries: [target] });
    if (remind) await crm.addTask({ title: `Follow up with ${displayName(card.entity)}`, due_on: remind, entries: [target] });
    return card;
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!chosen || amount === null || (there && list)) return;
    setBusy(true);
    const card = await attempt(add);
    setBusy(false);
    if (!card) return;
    toast(`${displayName(card.entity)} added to ${pipeline.name}`);
    onAdded?.(card.id);
    onClose();
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()} title={`Add to ${pipeline.name}`} width={460}>
      <form className="crm-form" onSubmit={submit}>
        {chosen ? (
          <div className="crm-chosen">
            {entity && <Avatar entity={entity} size={28} />}
            <strong>{entity ? displayName(entity) : text}</strong>
            {!entity && <span className="muted">New {kindLabel(pipeline.kind, 1)}</span>}
            {!given && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setEntity(null);
                  setText('');
                }}
              >
                Change
              </Button>
            )}
          </div>
        ) : (
          <FindEntry label={`Find or add ${oneKind(pipeline.kind)}`} kind={pipeline.kind} placeholder={pipeline.kind === 'company' ? 'Name or web address' : 'Name, LinkedIn or email'} onPick={setEntity} onNew={setText} />
        )}
        {chosen && (
          <>
            {there && (
              <div className="crm-row">
                <span>
                  Already on {pipeline.name}, in {pipeline.stages.find((s) => s.id === there.stage_id)?.name}
                </span>
                <ButtonLink size="sm" to={spacePath(space, `/p/${id}?card=${there.id}`)} onClick={onClose}>
                  Open its card
                </ButtonLink>
              </div>
            )}
            <div className="crm-form-row">
              <Labeled label={list ? 'Status' : 'Stage'}>{(fid) => <Select id={fid} label={list ? 'Status' : 'Stage'} value={stage} onChange={setStage} options={pipeline.stages.map((s) => ({ value: s.id, label: s.name }))} />}</Labeled>
              {space === 'team' && (
                <Labeled label={list ? 'Assignee' : 'Owner'}>{(fid) => <Select id={fid} label={list ? 'Assignee' : 'Owner'} value={owner} onChange={setOwner} options={people.map((p) => ({ value: p.id, label: personName(p, p.id) }))} />}</Labeled>
              )}
              <Labeled label="Value" error={amount === null && 'Not an amount'}>
                {(fid) => <Input id={fid} placeholder="1.5M" value={value} onChange={(e) => setValue(e.target.value)} />}
              </Labeled>
            </div>
            <Labeled label={noteField?.name ?? 'Note'}>{(fid) => <TextArea id={fid} rows={3} value={note} onChange={(e) => setNote(e.target.value)} autoFocus />}</Labeled>
            <div className="crm-remind">
              <span>{remind ? 'Remind me' : 'Remind me to follow up'}</span>
              <DuePicker value={remind} onChange={setRemind} />
            </div>
            <div className="dialog-actions">
              <Button variant="ghost" onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" disabled={busy || amount === null || (list && Boolean(there))}>
                {there && !list ? 'Add another' : 'Add'}
              </Button>
            </div>
          </>
        )}
      </form>
    </Dialog>
  );
}
