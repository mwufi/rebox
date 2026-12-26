-- 0121: public graphs this one keeps a live copy of (CONTRACTS §28).
--
-- The copy is an ordinary public layer (`public/<source>`) written by a bot of its own, so everything
-- private to this graph lies on top of it. The entries have the ids they have there.
create table upstream (
  id          text primary key,
  address     text not null,
  server_id   text not null unique,         -- who must be answering at the address (CONTRACTS §15)
  server_key  text not null,
  name        text not null,
  layer_id    text not null unique references layer,
  worker_id   text not null references worker,
  -- Where the first copy has got to: the last id read, '' before the first. Null: it is complete.
  copy_after  text default '',
  -- Where to go on in their stream of changes. Null: not asked yet.
  cursor      text,
  copied      int not null default 0,       -- entries read by the copy under way
  heard_at    timestamptz,                  -- the last sign of life
  error       text,                         -- why it is not up to date, for the owner
  skipped     jsonb not null default '[]',  -- [{id, why}]: fields that have another shape here
  ending      boolean not null default false,
  leased_by   text,                         -- the one process that follows it
  leased_until timestamptz,
  created_by  text not null,
  created_at  timestamptz not null default now()
);
grant select, insert, update, delete on upstream to rebox_app;
