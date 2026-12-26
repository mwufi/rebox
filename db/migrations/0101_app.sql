-- 0101: app keys (docs/PROTOCOL.md, "Connect"): a program that keeps one source of an account up to date.
create table app (
  id           text primary key,
  account_id   text not null references account on delete cascade,
  name         text not null,
  -- The one source it writes: user/<account>/<source>, and firm/<source> with `team`. Null: it only reads.
  source       text check (source ~ '^[a-z0-9_-]{1,40}$'),
  team         boolean not null default false check (not team or source is not null),
  -- own: what everyone sees and what this source wrote; team: the Team space too; me: all the account sees.
  reads        text not null default 'own' check (reads in ('own', 'team', 'me')),
  token_hash   text not null unique,            -- sha256 hex; the key itself is never stored
  created_at   timestamptz not null default now(),
  last_used_at timestamptz
);
create index app_account_idx on app (account_id);
grant select, insert, update, delete on app to rebox_app;
