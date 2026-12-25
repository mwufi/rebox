-- Every time someone else could get into an account (CONTRACTS §18): an owner's sign-in link was
-- used, or an owner made it a token. Only the person sees it; no route deletes it.
create table account_entry (
  id         bigint generated always as identity primary key,
  account_id text not null references account on delete cascade,
  made_by    text not null,                    -- account id, or 'admin' for the shared admin token
  how        text not null check (how in ('link','token')),
  at         timestamptz not null default now()
);
create index account_entry_account_idx on account_entry (account_id, id desc);
grant select, insert on account_entry to rebox_app;

-- Private ids carry the first 40 bits of their account's hash (§16). Two accounts never share them,
-- so nobody can pick a name that lets them take ids another person would use.
create function rebox_local_ids(id text) returns text language sql immutable strict
  as $$ select left(encode(sha256(convert_to(id, 'UTF8')), 'hex'), 10) $$;
create unique index account_local_ids_uq on account (rebox_local_ids(id));
