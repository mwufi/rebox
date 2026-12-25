-- What an import changed on cards and entries that were there before it, so undo can put it back.
create table crm_import_change (
  layer_id  text not null references layer on delete cascade,
  import_id text not null references crm_import on delete cascade,
  subject   text not null,                    -- card or entity id
  before    jsonb not null,                   -- card: {stage_id, stage_since, value, owner}; entry: {owner}
  after     jsonb not null,
  primary key (import_id, subject)
);
create index crm_import_change_subject_idx on crm_import_change (layer_id, subject);
alter table crm_import_change enable row level security;
alter table crm_import_change force row level security;
create policy crm_import_change_read on crm_import_change for select using (layer_id = any (rebox_visible()));
create policy crm_import_change_insert on crm_import_change for insert with check (layer_id = any (rebox_writable()));
create policy crm_import_change_update on crm_import_change for update using (layer_id = any (rebox_writable())) with check (layer_id = any (rebox_writable()));
create policy crm_import_change_delete on crm_import_change for delete using (layer_id = any (rebox_writable()));
grant select, insert, update, delete on crm_import_change to rebox_app;
