-- Roles, the Team space and the graph's own settings (CONTRACTS §17).

alter table account
  add column role   text not null default 'member' check (role in ('member','editor','steward','owner')),
  add column avatar text;

-- What the owner decides in the explorer. A null column falls back to the server's environment.
create table graph_setting (
  one         boolean primary key default true check (one),
  name        text,
  description text,
  licence     text,                            -- e.g. 'CC BY 4.0'
  contact     text,                            -- where a stranger asks for a correction or removal
  access      text check (access in ('public','private')),
  writes      text not null default 'reviewed' check (writes in ('open','reviewed','closed')),
  updated_at  timestamptz not null default now(),
  updated_by  text
);
insert into graph_setting (one) values (true);

-- Everything people write to a shared layer belongs to this worker. Trust 1 makes a person's
-- correction win over any bot's claim. It has no token, so nobody can sign in as it.
insert into worker (id, kind, source, owner, trust, layers, description) values
  ('people-external-000000', 'external', 'people', 'people', 1, '{public/people}',
   'Facts written by people signed in to this graph');

-- One row per change a person makes to a claim in a shared layer: who, what it was, what it became.
-- `before` and `after` are {value, valid_from, valid_to, retract, evidence}; null = no claim.
create table edit (
  id         bigserial primary key,
  at         timestamptz not null default now(),
  layer_id   text not null references layer on delete cascade,
  claim_id   bigint not null,
  subject    text not null,
  predicate  text not null,
  object_id  text,
  source_ref text not null,
  actor      text not null references account,
  before     jsonb,
  after      jsonb
);
create index edit_subject_idx on edit (subject, id);
create index edit_object_idx on edit (object_id, id) where object_id is not null;
create index edit_claim_idx on edit (claim_id, id);
create index edit_layer_idx on edit (layer_id, id);

-- It holds the same values as the claims, so the same row-level security applies.
alter table edit enable row level security;
alter table edit force  row level security;
create policy edit_read   on edit for select using (layer_id = any (rebox_visible()));
create policy edit_insert on edit for insert with check (layer_id = any (rebox_writable()));

grant select, update on graph_setting to rebox_app;
grant select, insert on edit to rebox_app;
revoke update, delete on edit from rebox_app;
