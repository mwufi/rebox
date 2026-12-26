/** The CRM API (CONTRACTS §21), one object per space. */
import { qs, type Client, type EntityRef } from '../api';
import type { OptionColor } from '../ui';

export type SpaceId = 'team' | 'me';

export interface Person {
  id: string;
  name: string | null;
  avatar: string | null;
}

export interface FieldOption {
  id: string;
  label: string;
  color: OptionColor;
}

export type FieldType = 'text' | 'number' | 'currency' | 'percent' | 'rating' | 'date' | 'checkbox' | 'select' | 'multi_select' | 'member' | 'entry' | 'entries' | 'url' | 'email' | 'phone';
/** What a server that does not list its field types can keep. */
export const FIRST_FIELD_TYPES: readonly FieldType[] = ['text', 'number', 'currency', 'date', 'checkbox', 'select', 'multi_select', 'member', 'entry', 'url'];

export interface Field {
  id: string;
  /** On every entry of this kind, or else on every card of `pipeline_id`. */
  kind: string | null;
  pipeline_id: string | null;
  name: string;
  type: FieldType;
  options: FieldOption[];
  /** For a field that holds entries: the only kind it takes, and its name on their pages. */
  target_kind?: string | null;
  inverse_name?: string | null;
  position: number;
}

export interface Stage {
  id: string;
  name: string;
  color: OptionColor;
  type: 'open' | 'won' | 'lost';
}
export type StageInput = Omit<Stage, 'id'> & { id?: string };

export type Layout = 'board' | 'list';

export interface Pipeline {
  id: string;
  name: string;
  kind: string;
  position: number;
  /** `list`: a shortlist, with each entry on it once. An older server does not say. */
  layout?: Layout;
  stages: Stage[];
  cards: number;
}

export interface Settings {
  space: SpaceId;
  can_manage: boolean;
  field_types?: FieldType[];
  currency: string;
  fields: Field[];
  pipelines: Pipeline[];
  /** Whether anyone has ever made a task here. */
  has_tasks: boolean;
  people: Person[];
  former_people: Person[];
  templates: { id: string; name: string; description: string }[];
}

export interface Card {
  id: string;
  pipeline_id: string;
  stage_id: string;
  entity: EntityRef;
  title: string | null;
  value: number | null;
  owner: string | null;
  stage_since: string;
  created_by: string;
  created_at: string;
  last_touch_at: string | null;
  next_task: { id: string; title: string; due_on: string | null } | null;
  values: Values;
  /** Changes when a person changes the card. An older server does not say. */
  revision?: string;
}

export type Values = Record<string, unknown>;

export interface Board {
  pipeline: Pipeline;
  stages: { id: string; count: number; total: number }[];
  cards: Card[];
}

export interface CardPatch {
  stage?: string;
  /** Right before this card; null = last in the stage. */
  before?: string | null;
  title?: string | null;
  value?: number | null;
  owner?: string | null;
  values?: Values;
}

export type NoteType = 'note' | 'call' | 'meeting' | 'email';

export interface Note {
  id: string;
  type: NoteType;
  body: string;
  happened_at: string;
  author: string;
  /** The assistant that wrote it for them. */
  via?: string | null;
  entries: EntityRef[];
  created_at: string;
  updated_at: string;
}

export interface Task {
  id: string;
  title: string;
  due_on: string | null;
  assignee: string | null;
  done_at: string | null;
  created_by: string;
  created_at: string;
  entries: EntityRef[];
}

export interface Tie {
  account: string;
  strength: number | null;
  context: string | null;
  touches: number;
  last_at: string | null;
}

/** From a calendar that someone on the team connected (CONTRACTS §24). */
export interface Meeting {
  key: string;
  at: string;
  ends_at: string;
  title: string | null;
  /** A title that only the reader sees, because it was their meeting. */
  own_title: string | null;
  who: string[];
}

/** What a space keeps about one entry. */
export interface EntryPanel {
  id: string;
  in_space: boolean;
  owner: string | null;
  added_by: string | null;
  added_at: string | null;
  last_touch: { at: string; by: string | null } | null;
  values: Values;
  /** What points here through fields that have a name for this side, by field; with its card when the field is on cards. */
  linked?: Record<string, { entity: EntityRef; card: string | null }[]>;
  cards: Card[];
  notes: Note[];
  tasks: Task[];
  meetings?: Meeting[];
  known_by: Tie[];
}

export type ImportTarget =
  | { to: 'name' | 'first_name' | 'last_name' | 'owner' | 'note' | 'stage' | 'value' }
  | { to: 'fact'; predicate: string }
  | { to: 'field'; field: string }
  | { to: 'new_field'; name: string; type: FieldType }
  | { to: 'link'; predicate: string; by: string }
  | { to: 'link_prop'; predicate: string; prop: string }
  /** A link that starts at the other entry, which is of `kind`: a book's author wrote it. */
  | { to: 'link_from'; predicate: string; kind: string; by: string };

export interface ImportSpec {
  kind: string;
  pipeline_id?: string | null;
  mapping: (ImportTarget | null)[];
  options?: { overwrite?: boolean; match_names?: boolean; date_order?: 'mdy' | 'dmy'; taken_down?: boolean };
}

export interface PreviewRow {
  key: string;
  name: string | null;
  action: 'create' | 'update' | 'skip';
  match: { by: 'key' | 'name'; entity: EntityRef } | null;
  others: EntityRef[];
  conflict?: boolean;
  /** What the row links to that is not there yet. An older server does not say. */
  adds?: { kind: string; name: string }[];
  /** New entries with the name of one that was taken down. They are left out unless `options.taken_down`. */
  taken_down?: { kind: string; name: string }[];
  problems: string[];
}

export interface ImportInfo {
  id: string;
  kind: string;
  pipeline_id: string | null;
  filename: string | null;
  status: 'open' | 'done' | 'undone';
  counts: Partial<Record<'rows' | 'created' | 'updated' | 'skipped', number>>;
  created_by: string;
  created_at: string;
}

export interface BatchResult {
  created: number;
  updated: number;
  skipped: number;
  problems: { row: number; message: string }[];
}

export interface NewEntry {
  entity?: string;
  kind?: string;
  name?: string;
  keys?: Record<string, string>;
  owner?: string | null;
  values?: Values;
}

const enc = encodeURIComponent;

export function crmClient(client: Client, space: SpaceId) {
  const root = `/v0/crm/${space}`;
  const get = <T>(path: string, signal?: AbortSignal) => client.request<T>('GET', root + path, { signal });
  const send = <T>(method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: unknown) => client.request<T>(method, root + path, { body });
  return {
    space,
    settings: () => get<Settings>(''),
    setCurrency: (currency: string) => send('PATCH', '', { currency }),
    applyTemplate: (template: string) => send<{ pipelines: Pipeline[] }>('POST', '/templates', { template }),

    addField: (field: { kind?: string; pipeline_id?: string; name: string; type: FieldType; options?: Omit<FieldOption, 'id'>[]; target_kind?: string | null; inverse_name?: string | null }) => send<Field>('POST', '/fields', field),
    updateField: (id: string, patch: { name?: string; options?: (Omit<FieldOption, 'id'> & { id?: string })[]; inverse_name?: string | null; position?: number }) => send<Field>('PATCH', `/fields/${id}`, patch),
    removeField: (id: string) => send('DELETE', `/fields/${id}`),
    addPipeline: (pipeline: { name: string; kind: string; stages?: StageInput[] }) => send<Pipeline>('POST', '/pipelines', pipeline),
    addShortlist: (list: { name: string; kind: string; entities?: string[] }) => send<{ pipeline: Pipeline; added: number }>('POST', '/shortlists', list),
    updatePipeline: (id: string, patch: { name?: string; layout?: Layout; stages?: StageInput[]; position?: number }) => send<Pipeline>('PATCH', `/pipelines/${id}`, patch),
    removePipeline: (id: string) => send('DELETE', `/pipelines/${id}`),

    board: (pipeline: string, p: { owner?: string; stage?: string; after?: string; limit?: number } = {}, signal?: AbortSignal) => get<Board>(`/pipelines/${pipeline}/cards${qs(p)}`, signal),
    addCard: (pipeline: string, card: { entity: string; stage?: string; title?: string; value?: number; owner?: string | null; values?: Values }) => send<Card>('POST', `/pipelines/${pipeline}/cards`, card),
    addCards: (pipeline: string, entities: string[]) => send<{ added: number; already: number }>('POST', `/pipelines/${pipeline}/cards/many`, { entities }),
    updateCards: (ids: string[], patch: CardPatch, revisions?: Record<string, string>) => send<{ cards: Card[] }>('PATCH', '/cards', { ids, patch, ...(revisions && { revisions }) }),
    /** An older server does not say `restorable`, and cannot put them back. */
    removeCards: (ids: string[]) => send<{ deleted: number; restorable?: boolean }>('POST', '/cards/remove', { ids }),
    restoreCards: (ids: string[]) => send<{ restored: number; already: number }>('POST', '/cards/restore', { ids }),

    addEntry: (entry: NewEntry) => send<{ id: string; created: boolean; added: boolean }>('POST', '/entries', entry),
    entry: (id: string, signal?: AbortSignal) => get<EntryPanel>(`/entries/${enc(id)}`, signal),
    updateEntry: (id: string, patch: { owner?: string | null; values?: Values; linked?: Record<string, { add?: string[]; remove?: string[] }> }) => send<EntryPanel>('PATCH', `/entries/${enc(id)}`, patch),
    removeEntries: (ids: string[]) => send<{ deleted: number }>('POST', '/entries/remove', { ids }),
    setTie: (id: string, strength: number, context?: string | null) => send<{ known_by: Tie[] }>('PUT', `/entries/${enc(id)}/tie`, { strength, context }),

    notes: (p: { entity?: string; cursor?: string; limit?: number }) => get<{ notes: Note[]; next: string | null }>(`/notes${qs(p)}`),
    addNote: (note: { type?: NoteType; body: string; happened_at?: string; entries: string[] }) => send<Note>('POST', '/notes', note),
    updateNote: (id: string, patch: { type?: NoteType; body?: string; happened_at?: string }) => send<Note>('PATCH', `/notes/${id}`, patch),
    removeNote: (id: string) => send('DELETE', `/notes/${id}`),

    tasks: (p: { entity?: string; assignee?: string; status?: 'open' | 'done' | 'all'; limit?: number }, signal?: AbortSignal) => get<{ tasks: Task[] }>(`/tasks${qs(p)}`, signal),
    addTask: (task: { title: string; due_on?: string | null; assignee?: string | null; entries?: string[] }) => send<Task>('POST', '/tasks', task),
    updateTask: (id: string, patch: { title?: string; due_on?: string | null; assignee?: string | null; done?: boolean }) => send<Task>('PATCH', `/tasks/${id}`, patch),
    removeTask: (id: string) => send('DELETE', `/tasks/${id}`),

    imports: (signal?: AbortSignal) => get<{ imports: ImportInfo[] }>('/imports', signal),
    previewImport: (spec: ImportSpec, rows: string[][]) => send<{ rows: PreviewRow[] }>('POST', '/imports/preview', { ...spec, rows }),
    startImport: (spec: ImportSpec, filename: string) => send<ImportInfo>('POST', '/imports', { ...spec, filename }),
    importRows: (id: string, offset: number, rows: string[][], decisions: Record<string, string>) => send<BatchResult>('POST', `/imports/${id}/rows`, { offset, rows, decisions }),
    finishImport: (id: string) => send<ImportInfo>('POST', `/imports/${id}/finish`),
    undoImport: (id: string) => send<ImportInfo & { kept: number }>('POST', `/imports/${id}/undo`),

    exportCsv: (p: { kind?: string; pipeline?: string }) => client.download(`${root}/export.csv${qs(p)}`),
    exportJson: () => client.download(`${root}/export.json`),
  };
}

export type CrmClient = ReturnType<typeof crmClient>;
