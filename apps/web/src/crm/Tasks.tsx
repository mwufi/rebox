/** Tasks: a row that can be ticked and changed, the box that adds one, and the page with all of them. */
import { CalendarDays, Trash2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useTitle } from '../lib/hooks';
import { Button, Checkbox, EmptyState, EntityChip, IconButton, Input, Menu, PageHeader, Tabs, toast } from '../ui';
import type { Task } from './client';
import { dayText, isOverdue, today } from './format';
import { attempt, useCrm, useLoaded, useMe } from './space';
import { EditText, PersonPic, PersonPicker } from './values';
import { usePeople } from './space';

/** Next Monday, or the one after when that is tomorrow. */
function nextWeek(): string {
  const day = new Date().getDay();
  const ahead = (8 - day) % 7 || 7;
  return today(ahead === 1 ? 8 : ahead);
}

export function DuePicker({ value, onChange }: { value: string | null; onChange: (day: string | null) => void }) {
  const [picking, setPicking] = useState(false);
  if (picking) {
    return (
      <input
        className="field crm-day"
        type="date"
        aria-label="Due"
        autoFocus
        defaultValue={value ?? today(1)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
        }}
        onBlur={(e) => {
          setPicking(false);
          if (e.target.value && e.target.value !== value) onChange(e.target.value);
        }}
      />
    );
  }
  return (
    <Menu
      label="Due"
      align="end"
      trigger={
        <button type="button" className="crm-due" data-overdue={isOverdue(value) || undefined} aria-label={value ? `Due ${dayText(value)}` : 'Set a due date'}>
          {value ? dayText(value) : <CalendarDays size={14} />}
        </button>
      }
      items={[
        { label: 'Today', onSelect: () => onChange(today()) },
        { label: 'Tomorrow', onSelect: () => onChange(today(1)) },
        { label: 'Next week', hint: dayText(nextWeek()), onSelect: () => onChange(nextWeek()) },
        { label: 'Pick a date', onSelect: () => setPicking(true) },
        ...(value ? (['separator', { label: 'No date', onSelect: () => onChange(null) }] as const) : []),
      ]}
    />
  );
}

export function TaskRow({ task, showEntries }: { task: Task; showEntries?: boolean }) {
  const { crm, space } = useCrm();
  const { find, nameOf } = usePeople();
  const change = (patch: Parameters<typeof crm.updateTask>[1]) => void attempt(() => crm.updateTask(task.id, patch));
  const done = task.done_at !== null;
  const tick = async () => {
    if (!(await attempt(() => crm.updateTask(task.id, { done: !done }))) || done) return;
    toast('Done', { action: { label: 'Undo', onClick: () => change({ done: false }) } });
  };
  return (
    <li className="crm-task" data-done={done || undefined}>
      <Checkbox checked={done} label={`Done: ${task.title}`} onChange={() => void tick()} />
      <EditText label="Task" value={task.title} onSave={(title) => title && change({ title })} />
      {showEntries && task.entries.map((e) => <EntityChip key={e.id} entity={e} size={16} />)}
      <DuePicker value={task.due_on} onChange={(due_on) => change({ due_on })} />
      {space === 'team' && (
        <PersonPicker label={`Assigned to ${task.assignee ? nameOf(task.assignee) : 'nobody'}`} value={task.assignee} onChange={(assignee) => change({ assignee })}>
          {task.assignee ? <PersonPic person={find(task.assignee)} /> : <span className="crm-nobody" />}
        </PersonPicker>
      )}
      <IconButton className="crm-reveal" size="sm" label="Delete task" icon={<Trash2 size={14} />} onClick={() => void attempt(() => crm.removeTask(task.id))} />
    </li>
  );
}

export function AddTask({ entries = [] }: { entries?: string[] }) {
  const { crm } = useCrm();
  const [title, setTitle] = useState('');
  const [due, setDue] = useState<string | null>(null);
  const add = async (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    if (!(await attempt(() => crm.addTask({ title, due_on: due, entries })))) return;
    setTitle('');
    setDue(null);
  };
  return (
    <form className="crm-add-task" onSubmit={add}>
      <Input aria-label="New task" placeholder="Add a task" value={title} onChange={(e) => setTitle(e.target.value)} />
      {title.trim() && (
        <>
          <DuePicker value={due} onChange={setDue} />
          <Button type="submit" size="sm" variant="primary">
            Add
          </Button>
        </>
      )}
    </form>
  );
}

const GROUPS: { title: string; has: (t: Task) => boolean }[] = [
  { title: 'Overdue', has: (t) => isOverdue(t.due_on) },
  { title: 'Today', has: (t) => t.due_on === today() },
  { title: 'Later', has: (t) => t.due_on !== null && t.due_on > today() },
  { title: 'No date', has: (t) => t.due_on === null },
];

export function TasksPage() {
  const { crm, space } = useCrm();
  const me = useMe();
  const [tab, setTab] = useState('mine');
  useTitle('Tasks');
  const tasks = useLoaded(`${space}:tasks:${tab}`, (signal) => crm.tasks(tab === 'mine' ? { assignee: me } : { status: tab === 'done' ? 'done' : 'open' }, signal));
  const list = tasks.data?.tasks;
  const groups = tab === 'done' ? [{ title: '', has: () => true }] : GROUPS;
  return (
    <div className="crm-page">
      <PageHeader title="Tasks">
        <Tabs
          label="Tasks"
          value={tab}
          onChange={setTab}
          tabs={[{ id: 'mine', label: 'Mine' }, ...(space === 'team' ? [{ id: 'all', label: 'Everyone’s' }] : []), { id: 'done', label: 'Done' }]}
        />
      </PageHeader>
      <div className="crm-page-body">
        {tab !== 'done' && <AddTask />}
        {tasks.error && !list && <EmptyState title="Tasks could not load">{tasks.error.message}</EmptyState>}
        {list?.length === 0 && <EmptyState title={tab === 'done' ? 'Nothing done yet' : 'Nothing to do'} />}
        {groups.map(({ title, has }) => {
          const rows = list?.filter(has) ?? [];
          return (
            rows.length > 0 && (
              <section key={title} className="crm-section" aria-label={title || 'Done'}>
                {title && <h3>{title}</h3>}
                <ul className="crm-list">
                  {rows.map((t) => (
                    <TaskRow key={t.id} task={t} showEntries />
                  ))}
                </ul>
              </section>
            )
          );
        })}
      </div>
    </div>
  );
}
