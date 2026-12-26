/** What a space keeps about one entry: owner, fields, pipelines, tasks, notes and who knows them. */
import { Plus } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { EntityRef } from '../api';
import { Button, EntityChip, Menu, OptionTag, SpaceIcon, Tabs, type MenuItem } from '../ui';
import { AddCard } from './AddCard';
import type { Card, EntryPanel, Field, Meeting, Settings, SpaceId, Tie } from './client';
import { ageText, dayOf, dayText } from './format';
import { Notes } from './Notes';
import { attempt, fieldsOf, ready, SPACE_NAME, spacePath, SpaceProvider, useCrm, useLoaded, useMe, usePeople, useSpace, useSpaces } from './space';
import { AddTask, TaskRow } from './Tasks';
import { EditEntries, EditText, FieldEditor, PersonLabel, PersonPicker } from './values';

export function Property({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="crm-property">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

/** `onPick` for a page that saves the change itself. */
export function StagePicker({ card, onMoved, onPick }: { card: Card; onMoved?: () => void; onPick?: (stage: string) => void }) {
  const { crm, pipelines } = useCrm();
  const stages = pipelines.find((p) => p.id === card.pipeline_id)?.stages ?? [];
  const stage = stages.find((s) => s.id === card.stage_id);
  const move = async (to: string) => {
    if (onPick) return onPick(to);
    if (await attempt(() => crm.updateCards([card.id], { stage: to }))) onMoved?.();
  };
  return (
    <Menu
      label="Stage"
      trigger={
        <button type="button" className="crm-value" aria-label={`Stage: ${stage?.name}`}>
          {stage && <OptionTag option={{ id: stage.id, label: stage.name, color: stage.color }} />}
        </button>
      }
      items={stages.map((s) => ({ label: <OptionTag option={{ id: s.id, label: s.name, color: s.color }} />, checked: s.id === card.stage_id, onSelect: () => void move(s.id) }))}
    />
  );
}

const STRENGTH = ['', 'Met', 'Knows', 'Knows well'];

function KnownBy({ entity, ties }: { entity: string; ties: Tie[] }) {
  const { crm } = useCrm();
  const me = useMe();
  const mine = ties.find((t) => t.account === me);
  const set = (strength: number, context = mine?.context) => void attempt(() => crm.setTie(entity, strength, context));
  const items: MenuItem[] = [
    ...[3, 2, 1].map((n) => ({ label: ['', 'I have met them', 'I know them', 'I know them well'][n], checked: mine?.strength === n, onSelect: () => set(n) })),
    ...(mine?.strength ? (['separator', { label: 'I do not know them', onSelect: () => set(0) }] as MenuItem[]) : []),
  ];
  return (
    <section className="crm-section" aria-label="Who knows them">
      <div className="crm-section-head">
        <h3>Who knows them</h3>
        <Menu label="How well do you know them?" align="end" items={items} trigger={<Button size="sm" variant="ghost">{mine?.strength ? 'Change' : 'I know them'}</Button>} />
      </div>
      <ul className="crm-list">
        {ties.map((t) => (
          <li key={t.account} className="crm-tie">
            <PersonLabel id={t.account} />
            <span className="muted">
              {[t.strength ? STRENGTH[t.strength] : null, t.touches ? `${t.touches} ${t.touches === 1 ? 'conversation' : 'conversations'}` : null, t.last_at ? dayText(dayOf(t.last_at)) : null].filter(Boolean).join(' · ')}
            </span>
            {t.account === me && t.strength ? (
              <EditText label="How you know them" value={t.context ?? ''} empty="How do you know them?" onSave={(v) => set(t.strength!, v || null)} />
            ) : (
              t.context && <span className="crm-tie-context">{t.context}</span>
            )}
          </li>
        ))}
        {ties.length === 0 && <li className="muted">Nobody has said so yet.</li>}
      </ul>
    </section>
  );
}

/** Owner and custom fields of the entry itself. */
export function EntryProperties({ entity, panel, setPanel }: { entity: EntityRef; panel: EntryPanel; setPanel: (change: (p: EntryPanel) => EntryPanel) => void }) {
  const space = useCrm();
  const save = (field: Field, value: unknown) => {
    setPanel((p) => ({ ...p, values: { ...p.values, [field.id]: value } }));
    void attempt(() => space.crm.updateEntry(entity.id, { values: { [field.id]: value } }));
  };
  const last = panel.last_touch;
  return (
    <dl className="crm-properties">
      {space.space === 'team' && (
        <Property label="Relationship owner">
          <PersonPicker label="Relationship owner" value={panel.owner} onChange={(owner) => void attempt(() => space.crm.updateEntry(entity.id, { owner }))} />
        </Property>
      )}
      {fieldsOf(space, { kind: entity.kind }).map((f) => (
        <Property key={f.id} label={f.name}>
          <FieldEditor field={f} value={panel.values[f.id]} onSave={(v) => save(f, v)} />
        </Property>
      ))}
      <Linked entity={entity} panel={panel} setPanel={setPanel} />
      {last && (
        <Property label="Last touch">
          <span className="crm-value" data-static>
            {dayText(dayOf(last.at))}
          </span>
        </Property>
      )}
    </dl>
  );
}

/** The other side of fields that hold entries: what points at this one, under the name the field has here. */
function Linked({ entity, panel, setPanel }: { entity: EntityRef; panel: EntryPanel; setPanel: (change: (p: EntryPanel) => EntryPanel) => void }) {
  const { crm, fields, space } = useCrm();
  const held = (f: Field) => panel.linked?.[f.id] ?? [];
  const save = (f: Field, next: EntityRef[]) => {
    const was = held(f).map((l) => l.entity.id);
    const add = next.map((e) => e.id).filter((id) => !was.includes(id));
    const remove = was.filter((id) => !next.some((e) => e.id === id));
    setPanel((p) => ({ ...p, linked: { ...p.linked, [f.id]: next.map((e) => ({ entity: e, card: null })) } }));
    void attempt(() => crm.updateEntry(entity.id, { linked: { [f.id]: { add, remove } } }));
  };
  return fields
    .filter((f) => f.inverse_name && (held(f).length > 0 || (f.kind && f.target_kind === entity.kind)))
    .map((f) => (
      <Property key={`in:${f.id}`} label={f.inverse_name!}>
        {f.kind ? (
          <EditEntries label={f.inverse_name!} entries={held(f).map((l) => l.entity)} kind={f.kind} onSave={(next) => save(f, next)} />
        ) : (
          <span className="crm-entries">
            {held(f).map((l) => (
              <EntityChip key={l.card} entity={l.entity} href={spacePath(space, `/p/${f.pipeline_id}?card=${l.card}`)} />
            ))}
          </span>
        )}
      </Property>
    ));
}

function EntryCards({ cards }: { cards: Card[] }) {
  const { pipelines, space } = useCrm();
  return (
    <section className="crm-section" aria-label="Pipelines">
      <h3>Pipelines</h3>
      <ul className="crm-list">
        {cards.map((c) => (
          <li key={c.id} className="crm-entry-card">
            <Link to={spacePath(space, `/p/${c.pipeline_id}?card=${c.id}`)}>{[pipelines.find((p) => p.id === c.pipeline_id)?.name, c.title].filter(Boolean).join(': ')}</Link>
            <StagePicker card={c} />
            <span className="muted" title="Time in this stage">
              {ageText(c.stage_since)}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** A row for each meeting, the next one first. The server sends the last ten. */
function Meetings({ meetings }: { meetings: Meeting[] }) {
  const { nameOf } = usePeople();
  const [all, setAll] = useState(false);
  const shown = all ? meetings : meetings.slice(0, 5);
  return (
    <section className="crm-section" aria-label="Meetings">
      <h3>Meetings</h3>
      <ul className="crm-list">
        {shown.map((m) => {
          const title = m.title ?? m.own_title;
          const who = m.who.map(nameOf).join(', ');
          const ahead = Date.parse(m.at) > Date.now() ? 'Coming up' : null;
          return (
            <li key={m.key} className="crm-meeting">
              <time dateTime={m.at} title={new Date(m.at).toLocaleString()}>
                {dayText(dayOf(m.at))}
              </time>
              <span className="grow">
                {title ?? who}
                {!m.title && m.own_title && (
                  <span className="private-mark" data-space="me" role="img" aria-label="Only you see this title" title="Only you see this title">
                    <SpaceIcon space="me" size={13} />
                  </span>
                )}
                <span className="muted">{[title && who, ahead].filter(Boolean).join(' · ')}</span>
              </span>
            </li>
          );
        })}
      </ul>
      {shown.length < meetings.length && (
        <Button size="sm" variant="ghost" onClick={() => setAll(true)}>
          Show more
        </Button>
      )}
    </section>
  );
}

export function EntrySections({ entity, panel }: { entity: EntityRef; panel: EntryPanel }) {
  const { space } = useCrm();
  return (
    <>
      <section className="crm-section" aria-label="Tasks">
        <h3>Tasks</h3>
        <ul className="crm-list">
          {panel.tasks.filter((t) => !t.done_at).map((t) => (
            <TaskRow key={t.id} task={t} />
          ))}
        </ul>
        <AddTask entries={[entity.id]} />
      </section>
      {panel.meetings && panel.meetings.length > 0 && <Meetings meetings={panel.meetings} />}
      <Notes entity={entity.id} notes={panel.notes} />
      {space === 'team' && entity.kind === 'person' && <KnownBy entity={entity.id} ties={panel.known_by} />}
    </>
  );
}

export const usePanel = (space: SpaceId, crm: { entry: (id: string, signal?: AbortSignal) => Promise<EntryPanel> }, id: string | null) =>
  useLoaded<EntryPanel>(id && `${space}:entry:${id}`, (signal) => crm.entry(id!, signal));

const hasAnything = (p: EntryPanel | undefined) => Boolean(p && (p.in_space || p.known_by.length));

function SpacePanel({ entity, panel, setPanel }: { entity: EntityRef; panel: EntryPanel; setPanel: (change: (p: EntryPanel) => EntryPanel) => void }) {
  const { crm, space } = useCrm();
  if (!panel.in_space) {
    return (
      <div className="crm-not-in">
        <p>{space === 'team' ? 'Your team keeps nothing about this yet.' : 'You keep nothing private about this yet.'}</p>
        <Button size="sm" onClick={() => void attempt(() => crm.addEntry({ entity: entity.id }))}>
          Add to {SPACE_NAME[space]}
        </Button>
      </div>
    );
  }
  return (
    <>
      <EntryProperties entity={entity} panel={panel} setPanel={setPanel} />
      {panel.cards.length > 0 && <EntryCards cards={panel.cards} />}
      <EntrySections entity={entity} panel={panel} />
    </>
  );
}

function OneSpace({ id, entity }: { id: SpaceId; entity: EntityRef }) {
  const space = useSpace(id);
  const panel = usePanel(id, space.crm, entity.id);
  if (!ready(space) || !panel.data) return null;
  return (
    <SpaceProvider space={space}>
      <SpacePanel entity={entity} panel={panel.data} setPanel={panel.setData} />
    </SpaceProvider>
  );
}

/** On an entry's page: the team's side of it, and the person's own. Nothing for things neither space keeps. */
export function CrmEntryPanel({ entity }: { entity: EntityRef }) {
  const spaces = useSpaces();
  return spaces.length ? <Panels key={entity.id} entity={entity} spaces={spaces} /> : null;
}

function Panels({ entity, spaces }: { entity: EntityRef; spaces: SpaceId[] }) {
  const team = useSpace('team', false);
  const me = useSpace('me', false);
  const inTeam = usePanel('team', team.crm, spaces.includes('team') ? entity.id : null).data;
  const inMine = usePanel('me', me.crm, entity.id).data;
  const [picked, setPicked] = useState<SpaceId | null>(null);
  if (!hasAnything(inTeam) && !hasAnything(inMine)) return null;
  const at = picked ?? (hasAnything(inTeam) ? 'team' : 'me');
  const who = at === 'team' ? 'Only your team sees this' : 'Only you see this';
  return (
    <section className="crm-panel" data-space={at} aria-label="Private notes and fields">
      <Tabs label="Space" value={at} onChange={(v) => setPicked(v as SpaceId)} tabs={spaces.map((id) => ({ id, label: SPACE_NAME[id] }))}>
        <span className="crm-who">
          <SpaceIcon space={at} />
          {who}
        </span>
      </Tabs>
      <OneSpace key={at} id={at} entity={entity} />
    </section>
  );
}

/** "Add to pipeline" on an entry's page. */
export function AddToWorkspace({ entity }: { entity: EntityRef }) {
  const spaces = useSpaces();
  const team = useSpaceIf(spaces, 'team');
  const me = useSpaceIf(spaces, 'me');
  const [adding, setAdding] = useState<{ space: SpaceId; pipeline: string } | null>(null);
  if (entity.kind === 'list' || !spaces.length || (!team && !me)) return null;
  const itemsOf = (s: (Settings & { crm: { addEntry: (e: { entity: string }) => Promise<unknown> } }) | null): MenuItem[] =>
    !s
      ? []
      : [
          ...(spaces.length > 1 ? [{ heading: SPACE_NAME[s.space] }] : []),
          ...s.pipelines.filter((p) => p.kind === entity.kind).map((p) => ({ label: p.name, onSelect: () => setAdding({ space: s.space, pipeline: p.id }) })),
          { label: s.pipelines.some((p) => p.kind === entity.kind) ? 'Without a pipeline' : 'Keep notes on it', onSelect: () => void attempt(() => s.crm.addEntry({ entity: entity.id })) },
        ];
  const space = adding && (adding.space === 'team' ? team : me);
  return (
    <>
      <Menu
        label="Add to"
        items={[...itemsOf(team), ...(team && me ? (['separator'] as const) : []), ...itemsOf(me)]}
        trigger={
          <Button variant="primary" icon={<Plus size={16} />}>
            Add to
          </Button>
        }
      />
      {space && adding && (
        <SpaceProvider space={space}>
          <AddCard pipeline={adding.pipeline} entity={entity} onClose={() => setAdding(null)} />
        </SpaceProvider>
      )}
    </>
  );
}

function useSpaceIf(spaces: SpaceId[], id: SpaceId) {
  const has = spaces.includes(id);
  const space = useSpace(id, has);
  return has && ready(space) ? space : null;
}
