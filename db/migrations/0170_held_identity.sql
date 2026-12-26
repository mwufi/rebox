-- People that a source's record names and the resolver would not guess at (CONTRACTS §8, "Held people").
--
-- A row binds the question to one version of one record, so that a decision reaches nothing else.
-- The record's person always gets an entry of its own (entity_id). "It is this one" is an ordinary
-- merge of that entry, so it is undone by an ordinary split and no fact has to be withdrawn.
create table held_identity (
  id           bigserial primary key,
  layer_id     text not null default rebox_work_layer(),
  review_id    bigint not null references review_item on delete cascade,
  source       text not null,
  external_id  text not null,
  content_hash text not null,
  fingerprint  text not null,                -- which of the record's people: a hash of kind, name and keys
  entity_id    text not null,                -- the entry of its own; made when the facts are written
  identity     jsonb not null,               -- {kind, name, keys: [[predicate, value]]}, for the reviewer
  candidates   text[] not null,
  status       text not null default 'open'
               check (status in ('open', 'decided', 'applied', 'superseded')),
  target       text,                         -- the candidate that was chosen; null = somebody new
  decided_by   text,
  decided_at   timestamptz,
  applied_at   timestamptz,
  note         text,                         -- why it is asked again, or no longer
  created_at   timestamptz not null default now(),
  unique (layer_id, source, external_id, content_hash, fingerprint),
  check ((status in ('decided', 'applied')) = (decided_by is not null and decided_at is not null))
);
create index held_identity_review_idx on held_identity (review_id);

alter table held_identity enable row level security;
create policy held_identity_layer on held_identity
  using (layer_id = 'public' or layer_id = any ((select rebox_visible())::text[]))
  with check (layer_id = 'public' or layer_id = any ((select rebox_visible())::text[]));
