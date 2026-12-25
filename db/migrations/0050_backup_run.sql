-- One row per backup (deploy/backup.sh), so the server can show the last one and tell when they stop.
create table backup_run (
  id    bigserial primary key,
  at    timestamptz not null default now(),
  ok    boolean not null,
  file  text,
  bytes bigint not null default 0,
  error text
);
create index backup_run_at_idx on backup_run (at desc);
revoke insert, update, delete on backup_run from rebox_app;
grant select on backup_run to rebox_app, rebox_metrics;
