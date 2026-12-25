-- Signing in through an OpenID Connect provider, invites and sessions (CONTRACTS §18).

-- One row per signed-in browser. account.token_hash stays for tokens an owner hands out.
create table account_session (
  token_hash   text primary key,               -- sha256 hex; the token itself is never stored
  account_id   text not null references account on delete cascade,
  created_at   timestamptz not null default now(),
  last_used_at timestamptz not null default now(),
  expires_at   timestamptz not null,
  renews       boolean not null default false  -- true: each use moves the expiry forward
);
create index account_session_account_idx on account_session (account_id);

-- Who an account is at a provider. (issuer, subject) is the identity; the email is only shown to owners.
create table account_identity (
  issuer       text not null,
  subject      text not null,
  account_id   text not null references account on delete cascade,
  provider     text not null,
  email        text,
  created_at   timestamptz not null default now(),
  last_used_at timestamptz not null default now(),
  primary key (issuer, subject)
);
create index account_identity_account_idx on account_identity (account_id);

-- A link that lets someone in. account_id set = a link that signs in that existing account.
create table invite (
  id         text primary key,
  code_hash  text not null unique,
  role       text not null check (role in ('member','editor','steward','owner')),
  email      text,                             -- lower case; only this verified address may use it
  account_id text references account on delete cascade,
  uses_left  int not null check (uses_left >= 0),
  used       int not null default 0,
  created_by text not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index invite_email_idx on invite (email) where email is not null;

-- A sign-in under way: ten minutes, single use.
create table sign_in (
  state        text primary key,               -- sha256 hex of the state sent to the provider
  provider     text not null,
  origin       text not null,                  -- the address of this server the browser came in on
  return_to    text not null,
  challenge    text not null,                  -- sha256 of a verifier only the starting page holds
  invite_hash  text,
  link_account text references account on delete cascade,
  nonce        text not null,
  verifier     text not null,                  -- PKCE towards the provider
  browser_hash text,                           -- the cookie of the browser that went to the provider
  code_hash    text unique,
  identity     jsonb,
  expires_at   timestamptz not null
);
create index sign_in_expires_idx on sign_in (expires_at);

-- joining: who may come in without an invite. join_domains: [{domain, role}] for work addresses.
alter table graph_setting
  add column joining      text not null default 'invited' check (joining in ('invited','anyone')),
  add column join_domains jsonb not null default '[]' check (jsonb_typeof(join_domains) = 'array');

grant select, insert, update, delete on account_session, account_identity, invite, sign_in to rebox_app;
