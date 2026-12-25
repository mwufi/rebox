-- A bot's new entry with the name of something taken down waits for an owner (CONTRACTS §20).

alter table removal drop constraint removal_status_check;
alter table removal add constraint removal_status_check check (status in ('open','done','dismissed','lifted','held'));
alter table removal
  add column namesake_of bigint references removal,
  add column worker_id   text,
  add column source_url  text;
create index removal_held_idx on removal (id) where status = 'held';
create index removal_entity_idx on removal (entity_id);
