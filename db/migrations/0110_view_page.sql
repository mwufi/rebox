-- Pages (CONTRACTS §26): what a saved view of kind `@page` shows. Its name, and a mark that moves with
-- every change, are claims like those of any saved view, so it is listed, shared and followed live as one.
-- The page itself is here, because a claim's value has to fit in an index entry.
create table view_page (
  view_id    text primary key references entity on delete cascade,
  layer_id   text not null references layer on delete cascade,
  page       jsonb not null,                  -- {name, description, blocks}
  previous   jsonb,                           -- the page before the last change, for undo
  changed_by text references account on delete set null,
  via        text,                            -- the assistant that made the change for them
  updated_at timestamptz not null default now()
);
create index view_page_layer_idx on view_page (layer_id);
alter table view_page enable row level security;
alter table view_page force row level security;
create policy view_page_read on view_page for select using (layer_id = any (rebox_visible()));
create policy view_page_insert on view_page for insert with check (layer_id = any (rebox_writable()));
create policy view_page_update on view_page for update using (layer_id = any (rebox_writable())) with check (layer_id = any (rebox_writable()));
create policy view_page_delete on view_page for delete using (layer_id = any (rebox_writable()));
grant select, insert, update, delete on view_page to rebox_app;
