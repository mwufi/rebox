-- Accounts and personal layers (CONTRACTS §16): a person signs in with a token, reads their own
-- user/<id>/* layers on top of the public graph, and writes to them.

create table account (
  id           text primary key check (id ~ '^[a-z0-9][a-z0-9_.-]{0,63}$'),
  name         text,
  token_hash   text,                           -- sha256 hex; the token itself is never stored
  status       text not null default 'active' check (status in ('active','revoked')),
  created_at   timestamptz not null default now(),
  last_seen_at timestamptz
);
grant select, insert, update on account to rebox_app;

-- Forgetting the last claim about a private entity removes the entity too.
create policy entity_delete on entity for delete using (home_layer = any (rebox_writable()));

-- A list is an entity in its owner's layer. `includes` points at things on this server;
-- `includes_remote` holds {server, id, kind, name} for things on another server.
insert into predicate (id, subject_kinds, object_kind, cardinality, meta) values
  ('includes',        '{list}', '*',  'many', '{"label":"Includes","private":true,"props":{"note":"text"}}'),
  ('includes_remote', '{list}', null, 'many', '{"label":"Includes from another server","value_type":"json","private":true}')
on conflict (id) do nothing;
