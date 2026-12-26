-- 0123: sending chosen facts back to a public graph this one follows (CONTRACTS §28).
alter table upstream
  add column key       text,                       -- an app key there; it has to be sent, so it is kept as it is
  add column key_name  text,                       -- whose it is there
  add column key_can   text check (key_can in ('suggest', 'publish')),
  add column key_error text,                       -- why it does not work any more
  add column kinds     text[] not null default '{}',  -- the kinds and fields it has, that also fit here
  add column fields    text[] not null default '{}';

create table upstream_sent (
  id            bigserial primary key,
  upstream_id   text not null references upstream on delete cascade,
  entity        text not null,                     -- the entry here it was sent from
  entities      text[] not null,                   -- every entry it names, so a takedown finds it
  facts         jsonb not null,                    -- [{key, op, predicate, value, object, valid_from, valid_to}]
  note          text,
  source        text,
  -- sending: no answer yet, or none that was understood. waiting: a suggestion nobody has decided on.
  -- lost: a suggestion that the key now used cannot see.
  status        text not null default 'sending' check (status in ('sending', 'waiting', 'published', 'accepted', 'declined', 'withdrawn', 'lost')),
  reason        text,                              -- why it was declined
  suggestion    bigint,                            -- its number there
  remote_entity text,                              -- what a new entry became there
  joined        boolean not null default false,    -- the entry here and that one are one
  sent_by       text not null,
  sent_at       timestamptz not null default now(),
  checked_at    timestamptz
);
create index upstream_sent_idx on upstream_sent (upstream_id, id);
create index upstream_sent_open_idx on upstream_sent (upstream_id) where status = 'waiting' or (remote_entity is not null and not joined);
create index upstream_sent_entities_idx on upstream_sent using gin (entities);
grant select, insert, update, delete on upstream_sent to rebox_app;
grant usage on sequence upstream_sent_id_seq to rebox_app;
