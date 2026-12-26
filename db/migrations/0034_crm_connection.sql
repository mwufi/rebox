-- What a person connects from outside (CONTRACTS §24): their calendar, by its private link.
--
-- The connection and everything read through it stay in that person's own layer. What they share is
-- copied to crm_meeting in the space they share with, one row per entry and meeting.
create table crm_connection (
  id         text primary key,
  layer_id   text not null references layer on delete cascade,
  account_id text not null references account on delete cascade,
  type       text not null check (type in ('calendar')),
  name       text not null,
  secret     text not null,                   -- the link; no route returns it
  share      text not null check (share in ('me', 'when', 'title')),
  next_at    timestamptz not null default now(),
  synced_at  timestamptz,
  error      text,
  created_at timestamptz not null default now()
);
create index crm_connection_due_idx on crm_connection (next_at);

create table crm_connection_item (
  layer_id      text not null references layer on delete cascade,
  connection_id text not null references crm_connection on delete cascade,
  key           text not null,                -- the same for everyone who was invited
  starts_at     timestamptz not null,
  ends_at       timestamptz not null,
  title         text,
  people        jsonb not null,               -- [{email, name}]
  primary key (connection_id, key)
);

create table crm_meeting (
  layer_id      text not null references layer on delete cascade,
  connection_id text not null references crm_connection on delete cascade,
  key           text not null,
  entity_id     text not null,
  account_id    text not null,
  starts_at     timestamptz not null,
  ends_at       timestamptz not null,
  title         text,                         -- null unless its owner shares titles
  primary key (connection_id, key, entity_id)
);
create index crm_meeting_entry_idx on crm_meeting (layer_id, entity_id, starts_at desc);

do $$
declare t text;
begin
  foreach t in array array['crm_connection','crm_connection_item','crm_meeting'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy %I on %I for select using (layer_id = any (rebox_visible()))', t || '_read', t);
    execute format('create policy %I on %I for insert with check (layer_id = any (rebox_writable()))', t || '_insert', t);
    execute format('create policy %I on %I for update using (layer_id = any (rebox_writable())) with check (layer_id = any (rebox_writable()))', t || '_update', t);
    execute format('create policy %I on %I for delete using (layer_id = any (rebox_writable()))', t || '_delete', t);
    execute format('grant select, insert, update, delete on %I to rebox_app', t);
  end loop;
end $$;
