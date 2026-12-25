-- Taking a person or thing down on request, and keeping it down (CONTRACTS §20).

-- One row per request or takedown. Once done it keeps the entry's opaque id and the owner's reason, never a name.
create table removal (
  id           bigserial primary key,
  entity_id    text not null,
  kind         text not null,
  status       text not null default 'open' check (status in ('open','done','dismissed','lifted')),
  requested_by text references account,
  requested_at timestamptz not null default now(),
  reason       text,
  decided_by   text,
  decided_at   timestamptz
);
create index removal_open_idx on removal (id) where status = 'open';

-- What may not come back: entity ids, and sha256 hashes of the identities (handle, domain…) they had.
create table removed_key (
  key        text primary key,
  removal_id bigint not null references removal on delete cascade
);
create index removed_key_removal_idx on removed_key (removal_id);

-- The worker logs each match after its write. For something removed, that log would keep the name.
create function rebox_skip_removed_log() returns trigger language plpgsql as $$
begin
  if exists (select 1 from removed_key where key = new.entity_id) then return null; end if;
  return new;
end $$;
create trigger resolution_log_skip_removed before insert on resolution_log
  for each row execute function rebox_skip_removed_log();

-- A takedown is the only thing that ever deletes from the record of edits.
create policy edit_delete on edit for delete using (layer_id = any (rebox_writable()));
grant delete on edit to rebox_app;
grant select, insert, update on removal to rebox_app;
grant select, insert, update, delete on removed_key to rebox_app;
grant usage, select on sequence removal_id_seq to rebox_app;
