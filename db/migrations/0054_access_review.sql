-- When an account's API token was last used, so that an owner can see the ones nobody needs (CONTRACTS §16).
alter table account add column token_used_at timestamptz;
