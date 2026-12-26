-- 0080: assistants a person connects over MCP, and how much of the graph each may see (CONTRACTS §23).
create table assistant (
  id           text primary key,
  account_id   text not null references account on delete cascade,
  name         text not null,
  -- What it is answered as: everyone, the account with its own space out of sight, or the account.
  sees         text not null check (sees in ('everyone', 'team', 'me')),
  -- May add notes to the private spaces it sees. Nothing lets one change what everyone sees.
  writes       boolean not null default false check (not writes or sees <> 'everyone'),
  token_hash   text not null unique,            -- sha256 hex; the key itself is never stored
  created_at   timestamptz not null default now(),
  last_used_at timestamptz
);
create index assistant_account_idx on assistant (account_id);
grant select, insert, update, delete on assistant to rebox_app;

-- The assistant that wrote a note for its author.
alter table crm_note add column via text;
