-- Monitors that go on with the browser closed (CONTRACTS §29).
--
-- Both tables belong to a layer of the account's own, user/<id>/monitors. An event says which link
-- ended or started and when, and nothing else: what is shown is read from the graph each time.
create table monitor (
  id           text primary key,
  layer_id     text not null references layer on delete cascade,
  account_id   text not null references account on delete cascade,
  question     jsonb not null,                -- {network: {list}, predicate, event, during}
  paused       boolean not null default false,
  started_at   timestamptz not null,          -- what was known by then is not news
  -- How far the server has got. What its owner has read is on the events.
  completed_at timestamptz,                   -- the time of the last whole answer; a partial or failed one leaves it
  checked_at   timestamptz,                   -- when that answer was last known to be current
  place        text,                          -- where that was in the change feed (migration 0100)
  answer       text not null default 'waiting' check (answer in ('waiting', 'complete', 'partial', 'failed', 'unavailable')),
  tries        int not null default 0,        -- since the last whole answer
  next_at      timestamptz not null,
  leased_by    text,                          -- the one run that may save its answer
  leased_until timestamptz,
  created_at   timestamptz not null default now(),
  unique (layer_id, question)
);
create index monitor_due_idx on monitor (next_at) where not paused;

create table monitor_event (
  id         text primary key,
  monitor_id text not null references monitor on delete cascade,
  layer_id   text not null references layer on delete cascade,
  subject    text not null references entity on delete cascade,
  object     text not null references entity on delete cascade,
  episode    text not null,                   -- '' or the key of a repeated link (migration 0094)
  event_at   timestamptz not null,
  noticed_at timestamptz not null,
  silent     boolean not null,                -- known before it could be news; kept so that it never becomes news
  read_at    timestamptz,
  gone_at    timestamptz,                     -- when a whole answer first came without it
  unique (monitor_id, subject, object, episode, event_at)
);
create index monitor_event_subject_idx on monitor_event (subject);
create index monitor_event_object_idx on monitor_event (object);

do $$
declare t text;
begin
  foreach t in array array['monitor','monitor_event'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy %I on %I for select using (layer_id = any ((select rebox_visible())::text[]))', t || '_read', t);
    execute format('create policy %I on %I for insert with check (layer_id = any ((select rebox_writable())::text[]))', t || '_insert', t);
    execute format('create policy %I on %I for update using (layer_id = any ((select rebox_writable())::text[])) with check (layer_id = any ((select rebox_writable())::text[]))', t || '_update', t);
    execute format('create policy %I on %I for delete using (layer_id = any ((select rebox_writable())::text[]))', t || '_delete', t);
    execute format('grant select, insert, update, delete on %I to rebox_app', t);
  end loop;
end $$;
