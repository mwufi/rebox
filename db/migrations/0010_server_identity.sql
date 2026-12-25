-- This server's permanent identity (CONTRACTS §15): one key pair, made once and kept in the
-- database so it moves with it. A client that pinned the public key can tell this server from
-- another one answering at the same address.
create table server_identity (
  one         boolean primary key default true check (one),
  id          text not null,
  public_key  text not null,                  -- SPKI DER, base64url (ECDSA P-256)
  private_key text not null,                  -- PKCS#8 DER, base64url; never leaves the API
  created_at  timestamptz not null default now()
);
grant select, insert on server_identity to rebox_app;
