/** A pipeline as a board: stages side by side, cards that can be dragged between them. */
import { CalendarDays, MoreHorizontal, Plus, SquareArrowOutUpRight, Trash2 } from 'lucide-react';
import { useState, type DragEvent } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { entityPath } from '../components/bits';
import { displayName } from '../lib/format';
import { useTitle } from '../lib/hooks';
import { Avatar, Button, ButtonLink, EmptyState, IconButton, Menu, OptionTag, PageHeader, PrivateMark, Select, SidePanel, SpaceIcon, Tooltip, toast } from '../ui';
import { AddCard } from './AddCard';
import type { Board, Card, Pipeline, Stage } from './client';
import { CopyToMine } from './CopyEntries';
import { EntryProperties, EntrySections, Property, StagePicker, usePanel } from './Entry';
import { ageText, dayText, isOverdue, moneyText } from './format';
import { useSaveCard, type CardWas, type SaveCard } from './saveCard';
import { ShortlistTable } from './Shortlist';
import { attempt, fieldsOf, personName, spacePath, useCrm, useLoaded, useMe, usePeople } from './space';
import { EditMoney, EditText, FieldEditor, PersonPic, PersonPicker } from './values';

/** The board after a card moves: before another card, or last in the stage. */
export function moveCard(board: Board, id: string, stage: string, before: string | null): Board {
  const card = board.cards.find((c) => c.id === id);
  if (!card || before === id) return board;
  const rest = board.cards.filter((c) => c.id !== id);
  const at = before === null ? rest.length : rest.findIndex((c) => c.id === before);
  const moved = { ...card, stage_id: stage, ...(card.stage_id === stage ? {} : { stage_since: new Date().toISOString() }) };
  const sum = (s: Board['stages'][number], sign: number) => ({ ...s, count: s.count + sign, total: s.total + sign * (card.value ?? 0) });
  return {
    ...board,
    cards: [...rest.slice(0, at), moved, ...rest.slice(at)],
    stages: board.stages.map((s) => (card.stage_id === stage ? s : s.id === stage ? sum(s, 1) : s.id === card.stage_id ? sum(s, -1) : s)),
  };
}

/** The card the pointer is above the middle of: a dropped card goes before it. */
function cardBelow(list: HTMLElement, y: number, dragged: string): string | null {
  for (const el of list.querySelectorAll<HTMLElement>('[data-card]')) {
    const box = el.getBoundingClientRect();
    if (el.dataset.card !== dragged && y < box.top + box.height / 2) return el.dataset.card!;
  }
  return null;
}

function CardTile({ card, currency, tags, open, onOpen, onDragStart, onDragEnd, dragging }: {
  card: Card;
  currency: string;
  /** The pipeline's select fields, shown as tags. */
  tags: { label: string; color: Stage['color']; id: string }[];
  open: boolean;
  onOpen: () => void;
  onDragStart: () => void;
  onDragEnd: () => void;
  dragging: boolean;
}) {
  const { space } = useCrm();
  const { find, nameOf } = usePeople();
  const task = card.next_task;
  return (
    <li>
      <button
        type="button"
        className="crm-card"
        data-card={card.id}
        data-dragging={dragging || undefined}
        aria-expanded={open}
        draggable
        onDragStart={(e) => {
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', displayName(card.entity));
          onDragStart();
        }}
        onDragEnd={onDragEnd}
        onClick={onOpen}
      >
        <span className="crm-card-name">
          <Avatar entity={card.entity} size={20} />
          <span>{displayName(card.entity)}</span>
          <PrivateMark id={card.entity.id} />
          {card.value !== null && <span className="crm-card-value">{moneyText(card.value, currency, true)}</span>}
        </span>
        {card.title && <span className="crm-card-title">{card.title}</span>}
        <span className="crm-card-foot">
          {tags.map((t) => (
            <OptionTag key={t.id} option={t} />
          ))}
          {task && (
            <span className="crm-due" data-overdue={isOverdue(task.due_on) || undefined} title={task.title}>
              <CalendarDays size={12} aria-label="Next task" />
              {task.due_on ? dayText(task.due_on) : 'Task'}
            </span>
          )}
          <span className="crm-card-end">
            <span className="muted" title="Time in this stage">
              {ageText(card.stage_since)}
            </span>
            {space === 'team' && card.owner && (
              <span title={nameOf(card.owner)}>
                <PersonPic person={find(card.owner)} size={18} />
              </span>
            )}
          </span>
        </span>
      </button>
    </li>
  );
}

function CardDetails({ card, pipeline, onClose, onSave }: { card: Card; pipeline: Pipeline; onClose: () => void; onSave: SaveCard }) {
  const space = useCrm();
  const { crm } = space;
  const { data: panel, setData: setPanel } = usePanel(space.space, crm, card.entity.id);
  const list = pipeline.layout === 'list';
  const save = (patch: CardWas, was?: CardWas) => void onSave(card, patch, was);
  const remove = async () => {
    if (!(await attempt(() => crm.removeCards([card.id])))) return;
    onClose();
    toast(`${displayName(card.entity)} taken off ${pipeline.name}`);
  };
  return (
    <SidePanel
      open
      onOpenChange={(open) => !open && onClose()}
      title={
        <span className="crm-panel-title">
          <Avatar entity={card.entity} size={24} />
          {displayName(card.entity)}
        </span>
      }
      actions={
        <>
          <Tooltip label="Open page">
            <Link className="icon-btn" to={entityPath(card.entity.id)} aria-label="Open page">
              <SquareArrowOutUpRight size={16} />
            </Link>
          </Tooltip>
          <Menu
            align="end"
            trigger={<IconButton label="Card actions" icon={<MoreHorizontal size={16} />} tooltip={false} />}
            items={[{ label: `Take off ${pipeline.name}`, icon: <Trash2 size={15} />, danger: true, onSelect: () => void remove() }]}
          />
        </>
      }
    >
      <dl className="crm-properties">
        <Property label={list ? 'Status' : 'Stage'}>
          <StagePicker card={card} onPick={(stage) => save({ stage })} />
        </Property>
        <Property label="Value">
          <EditMoney label="Value" value={card.value} onSave={(value, was) => save({ value }, { value: was })} />
        </Property>
        {space.space === 'team' && (
          <Property label={list ? 'Assignee' : 'Owner'}>
            <PersonPicker label={list ? 'Assignee' : 'Owner'} value={card.owner} onChange={(owner) => save({ owner })} />
          </Property>
        )}
        <Property label="Title">
          <EditText label="Title" value={card.title ?? ''} onSave={(title, was) => save({ title: title || null }, { title: was || null })} />
        </Property>
        {fieldsOf(space, { pipeline: pipeline.id }).map((f) => (
          <Property key={f.id} label={f.name}>
            <FieldEditor field={f} value={card.values[f.id]} onSave={(v, was) => save({ values: { [f.id]: v } }, was === undefined ? undefined : { values: { [f.id]: was } })} />
          </Property>
        ))}
      </dl>
      {panel && (
        <>
          <section className="crm-section" aria-label={`About ${displayName(card.entity)}`}>
            <h3>About {displayName(card.entity)}</h3>
            <EntryProperties entity={card.entity} panel={panel} setPanel={setPanel} />
          </section>
          <EntrySections entity={card.entity} panel={panel} />
        </>
      )}
    </SidePanel>
  );
}

const OPEN_CARDS = 200;

export function PipelinePage() {
  const { id = '' } = useParams();
  const space = useCrm();
  const { crm, currency, can_manage } = space;
  const me = useMe();
  const [params, setParams] = useSearchParams();
  const owner = params.get('owner');
  const open = params.get('card');
  const [adding, setAdding] = useState<string | null>(null);
  const [drag, setDrag] = useState<{ card: string; over: string | null; before: string | null } | null>(null);
  const [more, setMore] = useState(false);
  const [copying, setCopying] = useState<Card[] | null>(null);
  const known = space.pipelines.find((p) => p.id === id);
  const list = known?.layout === 'list';
  const limit = more || list ? 1000 : OPEN_CARDS;
  const board = useLoaded(`${space.space}:board:${id}:${owner}:${limit}`, (signal) => crm.board(id, { owner: owner ?? undefined, limit }, signal));
  const pipeline = board.data?.pipeline ?? known;
  const { save, conflict } = useSaveCard(pipeline, board.setData);
  useTitle(pipeline?.name);

  const set = (key: string, value: string | null) =>
    setParams(
      (p) => {
        if (value === null) p.delete(key);
        else p.set(key, value);
        return p;
      },
      { replace: true },
    );
  if (!pipeline) return <EmptyState title={board.error ? 'This pipeline is not here' : 'Loading…'}>{board.error?.message}</EmptyState>;

  const drop = (stage: string, before: string | null) => {
    if (!drag) return;
    const card = cards.find((c) => c.id === drag.card);
    setDrag(null);
    if (!card) return;
    board.setData((b) => moveCard(b, card.id, stage, before));
    void save(card, { stage, before });
  };
  // People who left still own cards until someone takes them over.
  const owners = [...space.people, ...space.former_people]
    .map((p) => ({ value: p.id, label: p.id === me ? 'Mine' : personName(p, p.id) }))
    .sort((a, b) => Number(b.value === me) - Number(a.value === me));
  const tagFields = fieldsOf(space, { pipeline: id }).filter((f) => f.type === 'select');
  const cards = board.data?.cards ?? [];
  const opened = cards.find((c) => c.id === open);

  return (
    <div className="crm-board-page">
      <PageHeader
        title={pipeline.name}
        actions={
          <>
            {space.space === 'team' && (
              <Select label="Whose cards" value={owner ?? ''} onChange={(v) => set('owner', v || null)} options={[{ value: '', label: 'Everyone’s' }, ...owners]} />
            )}
            <Menu
              align="end"
              trigger={<IconButton label="Pipeline actions" icon={<MoreHorizontal size={16} />} tooltip={false} />}
              items={[
                ...(space.space === 'team' ? [{ label: 'Copy to a list of my own', disabled: !cards.length, onSelect: () => setCopying(cards) }] : []),
                { label: 'Import a CSV', to: spacePath(space.space, `/import?pipeline=${id}`) },
                { label: 'Export as CSV', onSelect: () => void saveFile(() => crm.exportCsv({ pipeline: id }), `${pipeline.name}.csv`) },
                ...(can_manage ? [{ label: list ? 'Show as a board' : 'Show as a list', onSelect: () => void attempt(() => crm.updatePipeline(id, { layout: list ? 'board' : 'list' })) }] : []),
                ...(can_manage ? [{ label: 'Edit stages and fields', to: spacePath(space.space, `/settings?pipeline=${id}`) }] : []),
              ]}
            />
            <Button variant="primary" icon={<Plus size={16} />} onClick={() => setAdding(pipeline.stages[0]!.id)}>
              Add
            </Button>
          </>
        }
      />
      {list && space.space === 'team' && (
        <p className="crm-who crm-list-who">
          <SpaceIcon space="team" />
          Only your team can see and change this list.
        </p>
      )}
      {list && (cards.length > 0 || !board.data || owner) && (
        <ShortlistTable
          key={id}
          pipeline={pipeline}
          cards={cards}
          board={board.data}
          save={save}
          onOpen={(c) => set('card', c === open ? null : c)}
          onCopy={space.space === 'team' ? setCopying : undefined}
        />
      )}
      {!list && (
      <div className="crm-board" data-panel={opened ? '' : undefined}>
        {pipeline.stages.map((stage) => {
          const mine = cards.filter((c) => c.stage_id === stage.id);
          const totals = board.data?.stages.find((s) => s.id === stage.id);
          const over = drag?.over === stage.id;
          const onDragOver = (e: DragEvent<HTMLElement>) => {
            if (!drag) return;
            e.preventDefault();
            const before = cardBelow(e.currentTarget, e.clientY, drag.card);
            if (drag.over !== stage.id || drag.before !== before) setDrag({ ...drag, over: stage.id, before });
          };
          return (
            <section key={stage.id} className="crm-stage" aria-label={stage.name} data-over={over || undefined} onDragOver={onDragOver} onDrop={() => drop(stage.id, drag?.before ?? null)}>
              <header>
                <span className="crm-dot" data-color={stage.color} />
                <h2>{stage.name}</h2>
                <span className="muted">{totals?.count ?? ''}</span>
                {Boolean(totals?.total) && <span className="crm-stage-total">{moneyText(totals!.total, currency, true)}</span>}
                <IconButton size="sm" label={`Add to ${stage.name}`} icon={<Plus size={14} />} onClick={() => setAdding(stage.id)} />
              </header>
              <ul>
                {mine.map((c) => (
                  <CardSlot key={c.id} line={over && drag?.before === c.id}>
                    <CardTile
                      card={c}
                      currency={currency}
                      tags={tagFields.flatMap((f) => f.options.filter((o) => o.id === c.values[f.id]))}
                      dragging={drag?.card === c.id}
                      open={c.id === open}
                      onOpen={() => set('card', c.id === open ? null : c.id)}
                      onDragStart={() => setDrag({ card: c.id, over: null, before: null })}
                      onDragEnd={() => setDrag(null)}
                    />
                  </CardSlot>
                ))}
                {over && drag?.before === null && <li className="crm-drop" />}
              </ul>
              {totals && totals.count > mine.length && !more && (
                <Button size="sm" variant="ghost" onClick={() => setMore(true)}>
                  Show all {totals.count.toLocaleString('en-US')}
                </Button>
              )}
            </section>
          );
        })}
      </div>
      )}
      {board.data && cards.length === 0 && !owner && (
        <div className="crm-board-empty">
          <EmptyState
            title={`Nothing on ${pipeline.name} yet`}
            action={
              <>
                <ButtonLink to={spacePath(space.space, `/import?pipeline=${id}`)}>Import a CSV</ButtonLink>
                <Button variant="primary" onClick={() => setAdding(pipeline.stages[0]!.id)}>
                  Add the first one
                </Button>
              </>
            }
          />
        </div>
      )}
      {opened && <CardDetails key={opened.id} card={opened} pipeline={pipeline} onSave={save} onClose={() => set('card', null)} />}
      {copying && <CopyToMine cards={copying} onClose={() => setCopying(null)} />}
      {conflict}
      {adding && <AddCard pipeline={id} stage={adding} onClose={() => setAdding(null)} onAdded={(c) => set('card', c)} />}
    </div>
  );
}

function CardSlot({ line, children }: { line: boolean; children: React.ReactNode }) {
  return (
    <>
      {line && <li className="crm-drop" />}
      {children}
    </>
  );
}

/** Saves what the server sends as a file on the person's computer. */
export async function saveFile(load: () => Promise<Blob>, name: string) {
  const blob = await attempt(load);
  if (!blob) return;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}
