-- Suggestions, and who approved or undid what (CONTRACTS §19).

-- Changes proposed by people who may not publish. Never read through the graph's own reads: only
-- the author and stewards see one, and nothing in it is a claim until a steward accepts it.
create table suggestion (
  id          bigserial primary key,
  created_at  timestamptz not null default now(),
  author      text not null references account,
  changes     jsonb not null,                  -- the request body of POST /v0/edits, normalised
  note        text,
  source      text,
  status      text not null default 'open' check (status in ('open','accepted','declined','withdrawn')),
  decided_by  text,
  decided_at  timestamptz,
  reason      text,
  check (note is not null or source is not null)
);
create index suggestion_open_idx on suggestion (id) where status = 'open';
create index suggestion_author_idx on suggestion (author, id);

-- One action = everything one person changed in one go; it is undone as a whole.
alter table edit
  add column action        text not null default gen_random_uuid()::text,
  add column note          text,
  add column suggestion_id bigint references suggestion,
  add column approved_by   text,
  add column undoes        text;                -- the action this one reversed
create index edit_action_idx on edit (action);
create index edit_undoes_idx on edit (undoes) where undoes is not null;
create index edit_at_idx on edit (at);
create index merge_log_from_idx on merge_log (from_id);
create index merge_log_into_idx on merge_log (into_id);

grant select, insert, update on suggestion to rebox_app;
grant usage, select on sequence suggestion_id_seq to rebox_app;
