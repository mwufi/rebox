-- 0081: assistants that sign in, such as Claude on the web, next to those given a key (CONTRACTS §23).
alter table assistant alter column token_hash drop not null;
alter table assistant
  -- The https address that says which program it is. Null for one that was given a key.
  add column client         text,
  -- It runs on somebody's computer, where any program can give that address as its own.
  add column local          boolean not null default false,
  -- While the person's yes waits to be collected: the code for it, where it goes, and the challenge it was asked with.
  add column code_hash      text unique,
  add column redirect_uri   text,
  add column challenge      text,
  -- When the code, and after it the token, stops working. Null for a key, which works until it is ended.
  add column expires_at     timestamptz,
  add column refresh_hash   text unique,
  -- The refresh token before this one. Seeing it again after the new pair was used means it was copied.
  add column refresh_before text unique,
  add column refresh_unused boolean not null default false,
  add check ((client is null) = (expires_at is null));
