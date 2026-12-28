-- 0210: changes an assistant proposes to the person it works for (CONTRACTS §30).
--
-- A proposal belongs to a layer of the account's own, user/<id>/proposals, whoever its changes are for:
-- until the person approves them, nobody else can read a word of it. None of it is a claim.
create table proposal (
  id           bigserial primary key,
  layer_id     text not null references layer on delete cascade,
  account_id   text not null references account on delete cascade,
  assistant_id text references assistant on delete set null,
  via          text not null,                  -- what the assistant was called
  space        text not null check (space in ('everyone', 'team', 'me')),
  changes      jsonb not null,                 -- as in suggestion: the request body of POST /v0/edits, normalised
  decisions    text[] not null,                -- of each change, in the same order: open, approved or declined
  -- New things that exist by now, {key: entity id}, and ones a steward is still to decide on, {key: suggestion id}.
  made         jsonb not null default '{}',
  sent         jsonb not null default '{}',
  status       text not null default 'open' check (status in ('open', 'decided', 'withdrawn')),
  created_at   timestamptz not null default now(),
  decided_at   timestamptz,
  busy_until   timestamptz                     -- somebody is deciding right now; a request that died loses it after this
);
create index proposal_open_idx on proposal (layer_id, id) where status = 'open';
create index proposal_layer_idx on proposal (layer_id, id);
create index proposal_assistant_idx on proposal (assistant_id) where assistant_id is not null;

alter table proposal enable row level security;
alter table proposal force row level security;
create policy proposal_read on proposal for select using (layer_id = any ((select rebox_visible())::text[]));
create policy proposal_insert on proposal for insert with check (layer_id = any ((select rebox_writable())::text[]));
create policy proposal_update on proposal for update using (layer_id = any ((select rebox_writable())::text[])) with check (layer_id = any ((select rebox_writable())::text[]));
create policy proposal_delete on proposal for delete using (layer_id = any ((select rebox_writable())::text[]));
grant select, insert, update, delete on proposal to rebox_app;
grant usage, select on sequence proposal_id_seq to rebox_app;

-- The assistant that worked it out for the person who made the change.
alter table edit add column via text;
alter table suggestion add column via text;
