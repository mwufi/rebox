-- A revocable snapshot contains a title and public ids only. The underlying list
-- and its notes stay in their owner's private layer.
create table list_share (
  list_id text primary key references entity on delete cascade,
  owner text not null references account(id) on delete cascade,
  layer_id text not null check (layer_id = 'user/' || owner || '/lists'),
  nonce text not null,
  verifier text unique not null,
  title text not null,
  entries text[] not null check (cardinality(entries) between 1 and 1000),
  shared_at timestamptz not null default now()
);
alter table list_share enable row level security;
create policy list_owner on list_share
  using (layer_id = any ((select rebox_writable())::text[]))
  with check (layer_id = any ((select rebox_writable())::text[]));
create policy list_link on list_share for select
  using (verifier = current_setting('rebox.list_verifier', true));
grant select, insert, update, delete on list_share to rebox_app;
