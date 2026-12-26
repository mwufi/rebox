/** Notes about an entry, with a box to write one. A call or meeting is a note with a type. */
import { MoreHorizontal } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Button, EntityChip, IconButton, Menu, Select, TextArea } from '../ui';
import type { Note, NoteType } from './client';
import { dayOf, dayText, today } from './format';
import { attempt, useCrm, useMe, usePeople } from './space';

const TYPES: { value: NoteType; label: string }[] = [
  { value: 'note', label: 'Note' },
  { value: 'call', label: 'Call' },
  { value: 'meeting', label: 'Meeting' },
  { value: 'email', label: 'Email' },
];
const typeLabel = (t: NoteType) => TYPES.find((x) => x.value === t)!.label;

function Composer({ entity }: { entity: string }) {
  const { crm } = useCrm();
  const [body, setBody] = useState('');
  const [type, setType] = useState<NoteType>('note');
  const [day, setDay] = useState(today());
  const [busy, setBusy] = useState(false);

  const save = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!body.trim() || busy) return;
    setBusy(true);
    const happened_at = day === today() ? undefined : new Date(`${day}T12:00:00`).toISOString();
    const saved = await attempt(() => crm.addNote({ type, body, happened_at, entries: [entity] }));
    setBusy(false);
    if (!saved) return;
    setBody('');
    setType('note');
    setDay(today());
  };

  return (
    <form className="crm-composer" onSubmit={save}>
      <TextArea
        aria-label="New note"
        placeholder="Write a note"
        value={body}
        rows={2}
        onChange={(e) => setBody(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void save();
        }}
      />
      {body.trim() && (
        <div className="crm-composer-row">
          <Select size="sm" label="Type" value={type} options={TYPES} onChange={(v) => setType(v as NoteType)} />
          {type !== 'note' && <input className="field crm-day" type="date" aria-label="When" value={day} max={today()} onChange={(e) => e.target.value && setDay(e.target.value)} />}
          <Button type="submit" size="sm" variant="primary" disabled={busy}>
            Save
          </Button>
        </div>
      )}
    </form>
  );
}

function NoteItem({ note, entity }: { note: Note; entity: string }) {
  const { crm, can_manage } = useCrm();
  const { nameOf } = usePeople();
  const me = useMe();
  const [draft, setDraft] = useState<string | null>(null);
  const mine = note.author === me || can_manage;
  const others = note.entries.filter((e) => e.id !== entity);
  return (
    <li className="crm-note">
      <div className="crm-note-head">
        <strong>{nameOf(note.author)}</strong>
        <span className="muted">
          {note.via && `with ${note.via} · `}
          {note.type !== 'note' && `${typeLabel(note.type)} · `}
          <time dateTime={note.happened_at}>{dayText(dayOf(note.happened_at))}</time>
        </span>
        {mine && (
          <Menu
            align="end"
            trigger={<IconButton size="sm" label="Note actions" icon={<MoreHorizontal size={14} />} tooltip={false} />}
            items={[
              { label: 'Edit', onSelect: () => setDraft(note.body) },
              { label: 'Delete', danger: true, onSelect: () => void attempt(() => crm.removeNote(note.id)) },
            ]}
          />
        )}
      </div>
      {draft === null ? (
        <p className="crm-note-body">{note.body}</p>
      ) : (
        <div className="crm-composer">
          <TextArea aria-label="Edit note" autoFocus value={draft} onChange={(e) => setDraft(e.target.value)} />
          <div className="crm-composer-row">
            <Button size="sm" variant="ghost" onClick={() => setDraft(null)}>
              Cancel
            </Button>
            <Button
              size="sm"
              variant="primary"
              disabled={!draft.trim()}
              onClick={async () => {
                if (await attempt(() => crm.updateNote(note.id, { body: draft }))) setDraft(null);
              }}
            >
              Save
            </Button>
          </div>
        </div>
      )}
      {others.length > 0 && (
        <div className="crm-with">
          {others.map((e) => (
            <EntityChip key={e.id} entity={e} size={16} />
          ))}
        </div>
      )}
    </li>
  );
}

export function Notes({ entity, notes }: { entity: string; notes: Note[] }) {
  const { crm } = useCrm();
  const [older, setOlder] = useState<Note[] | null>(null);
  const all = older ?? notes;
  return (
    <section className="crm-section" aria-label="Notes">
      <h3>Notes</h3>
      <Composer entity={entity} />
      <ul className="crm-list">
        {all.map((n) => (
          <NoteItem key={n.id} note={n} entity={entity} />
        ))}
      </ul>
      {notes.length === 20 && !older && (
        <Button size="sm" variant="ghost" onClick={() => void crm.notes({ entity, limit: 200 }).then((r) => setOlder(r.notes))}>
          Show older notes
        </Button>
      )}
    </section>
  );
}
