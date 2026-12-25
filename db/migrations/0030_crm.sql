-- The CRM layer (CONTRACTS §21): a private working space on top of the graph.
--
-- A space is one layer: `firm/crm` (Team) or `user/<id>/crm` (Only me). Real facts (names, domains,
-- links between people and companies) are claims in that layer. Everything else lives in the crm_*
-- tables below, because a claim needs a predicate and predicates are readable by everyone, so a
-- team's field names would leak. Every table carries layer_id and the same row-level security as
-- `claim`: a transaction sees and writes only the layers given to rebox_set_view.
--
-- Entity ids are stored without a foreign key: a team's notes must survive a public source being
-- deleted and rebuilt. `crm_record.label` keeps the last known name for that case.

insert into layer (id, scope, owner, source, status) values ('firm/crm', 'firm', null, 'crm', 'ready')
on conflict (id) do nothing;

-- New graphs get this from the people template.
insert into predicate (id, subject_kinds, object_kind, cardinality, meta)
select 'linkedin', '{person,company}', null, 'many', '{"label":"LinkedIn","value_type":"url","identity":true,"normalize":"url"}'
where exists (select 1 from predicate where id = 'worked_at')
on conflict (id) do nothing;

create table crm_space (
  layer_id      text primary key references layer on delete cascade,
  currency      text not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  reconciled_at timestamptz,
  created_at    timestamptz not null default now()
);

create table crm_import (
  id          text primary key,
  layer_id    text not null references layer on delete cascade,
  kind        text not null,
  pipeline_id text,
  filename    text,
  spec        jsonb not null,                -- mapping and options
  status      text not null default 'open' check (status in ('open', 'done', 'undone')),
  counts      jsonb not null default '{}',
  created_by  text not null,
  created_at  timestamptz not null default now(),
  finished_at timestamptz
);
create index crm_import_layer_idx on crm_import (layer_id, created_at desc);

-- An entry the space tracks.
create table crm_record (
  layer_id      text not null references layer on delete cascade,
  entity_id     text not null,
  kind          text not null,
  label         text,
  owner         text,                         -- account id
  last_touch_at timestamptz,                  -- newest dated note
  last_touch_by text,
  import_id     text,
  added_by      text not null,
  added_at      timestamptz not null default now(),
  primary key (layer_id, entity_id)
);
create index crm_record_kind_idx on crm_record (layer_id, kind, added_at desc);
create index crm_record_import_idx on crm_record (import_id) where import_id is not null;

create table crm_pipeline (
  id         text primary key,
  layer_id   text not null references layer on delete cascade,
  name       text not null,
  kind       text not null,                   -- what its cards are about
  position   int not null default 0,
  created_by text not null,
  created_at timestamptz not null default now()
);
create index crm_pipeline_layer_idx on crm_pipeline (layer_id, position);

create table crm_stage (
  id          text primary key,
  layer_id    text not null references layer on delete cascade,
  pipeline_id text not null references crm_pipeline on delete cascade,
  name        text not null,
  color       text not null default 'slate',
  type        text not null default 'open' check (type in ('open', 'won', 'lost')),
  position    int not null
);
create index crm_stage_pipeline_idx on crm_stage (pipeline_id, position);

-- One entry's pass through a pipeline. The same entry can have several (Seed, then Series A).
create table crm_card (
  id          text primary key,
  layer_id    text not null references layer on delete cascade,
  pipeline_id text not null references crm_pipeline on delete cascade,
  stage_id    text not null references crm_stage,
  entity_id   text not null,
  title       text,
  value       numeric,
  owner       text,
  position    double precision not null,
  stage_since timestamptz not null default now(),
  import_id   text,
  created_by  text not null,
  created_at  timestamptz not null default now()
);
create index crm_card_board_idx on crm_card (pipeline_id, stage_id, position);
create index crm_card_entity_idx on crm_card (layer_id, entity_id);
create index crm_card_import_idx on crm_card (import_id) where import_id is not null;

-- A custom field on every entry of a kind, or on every card of a pipeline.
create table crm_field (
  id          text primary key,
  layer_id    text not null references layer on delete cascade,
  kind        text,
  pipeline_id text references crm_pipeline on delete cascade,
  name        text not null,
  type        text not null check (type in ('text','number','currency','date','checkbox','select','multi_select','member','entry','url')),
  options     jsonb not null default '[]',    -- select, multi_select: [{id, label, color}]
  position    int not null default 0,
  import_id   text,
  created_by  text not null,
  created_at  timestamptz not null default now(),
  check ((kind is null) <> (pipeline_id is null))
);
create index crm_field_layer_idx on crm_field (layer_id, position);

create table crm_value (
  layer_id   text not null references layer on delete cascade,
  field_id   text not null references crm_field on delete cascade,
  subject    text not null,                   -- entity id, or card id for a pipeline's field
  value      jsonb not null,
  -- What filters and sorts compare: a prefix, because a btree entry cannot hold a long text.
  value_key  text generated always as (left(lower(value #>> '{}'), 200)) stored,
  value_num  numeric generated always as (case when jsonb_typeof(value) = 'number' then (value #>> '{}')::numeric end) stored,
  import_id  text,
  prev       jsonb,                           -- what an import replaced, so undo can put it back
  updated_by text not null,
  updated_at timestamptz not null default now(),
  primary key (field_id, subject)
);
create index crm_value_subject_idx on crm_value (layer_id, subject);
create index crm_value_key_idx on crm_value (field_id, value_key);
create index crm_value_num_idx on crm_value (field_id, value_num) where value_num is not null;
create index crm_value_import_idx on crm_value (import_id) where import_id is not null;

create table crm_note (
  id          text primary key,
  layer_id    text not null references layer on delete cascade,
  type        text not null default 'note' check (type in ('note', 'call', 'meeting', 'email')),
  body        text not null,
  happened_at timestamptz not null default now(),
  author      text not null,
  import_id   text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index crm_note_layer_idx on crm_note (layer_id, happened_at desc);
create table crm_note_entry (
  layer_id  text not null references layer on delete cascade,
  note_id   text not null references crm_note on delete cascade,
  entity_id text not null,
  primary key (note_id, entity_id)
);
create index crm_note_entry_idx on crm_note_entry (layer_id, entity_id);

create table crm_task (
  id         text primary key,
  layer_id   text not null references layer on delete cascade,
  title      text not null,
  due_on     date,
  assignee   text,
  done_at    timestamptz,
  done_by    text,
  created_by text not null,
  created_at timestamptz not null default now()
);
create index crm_task_open_idx on crm_task (layer_id, due_on) where done_at is null;
create table crm_task_entry (
  layer_id  text not null references layer on delete cascade,
  task_id   text not null references crm_task on delete cascade,
  entity_id text not null,
  primary key (task_id, entity_id)
);
create index crm_task_entry_idx on crm_task_entry (layer_id, entity_id);

-- How well a teammate knows a person, as that teammate says it.
create table crm_tie (
  layer_id   text not null references layer on delete cascade,
  entity_id  text not null,
  account_id text not null,
  strength   int not null check (strength between 1 and 3),
  context    text,
  updated_at timestamptz not null default now(),
  primary key (layer_id, entity_id, account_id)
);

-- Who changed what. Ids are random, so they say nothing about activity in other spaces.
create table crm_event (
  id        text primary key,
  layer_id  text not null references layer on delete cascade,
  entity_id text,
  card_id   text,
  actor     text not null,
  verb      text not null,
  data      jsonb not null default '{}',
  at        timestamptz not null default clock_timestamp()
);
create index crm_event_layer_idx on crm_event (layer_id, at desc, id desc);
create index crm_event_entity_idx on crm_event (layer_id, entity_id, at desc, id desc);

-- An import looks up thousands of exact names at once.
create index if not exists search_name_lower_idx on search_name (lower(name));

do $$
declare t text;
begin
  foreach t in array array['crm_space','crm_import','crm_record','crm_pipeline','crm_stage','crm_card','crm_field','crm_value',
                           'crm_note','crm_note_entry','crm_task','crm_task_entry','crm_tie','crm_event'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy %I on %I for select using (layer_id = any (rebox_visible()))', t || '_read', t);
    execute format('create policy %I on %I for insert with check (layer_id = any (rebox_writable()))', t || '_insert', t);
    execute format('create policy %I on %I for update using (layer_id = any (rebox_writable())) with check (layer_id = any (rebox_writable()))', t || '_update', t);
    execute format('create policy %I on %I for delete using (layer_id = any (rebox_writable()))', t || '_delete', t);
    execute format('grant select, insert, update, delete on %I to rebox_app', t);
  end loop;
end $$;
