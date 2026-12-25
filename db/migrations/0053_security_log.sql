-- Who got in, who was refused, and who changed people, settings and bots or took data out (CONTRACTS §53).
create table security_log (
  id         bigint generated always as identity primary key,
  at         timestamptz not null default clock_timestamp(),
  action     text not null,
  actor      text,                             -- account or worker id, 'admin' or 'ingest' for the shared tokens; null = not signed in
  target     text,
  address    text,
  request_id text,
  detail     jsonb not null default '{}'
);
create index security_log_at_idx on security_log (at);
create index security_log_actor_idx on security_log (actor, id desc);
create index security_log_refused_idx on security_log (at) where action like '%.refused';

-- The API can add to it and read it, and never change it.
revoke all on security_log from rebox_app;
grant select, insert on security_log to rebox_app;

create function prune_security_log(keep_days int) returns bigint
language sql security definer set search_path = pg_catalog, public as $$
  with gone as (delete from public.security_log where at < now() - greatest(keep_days, 90) * interval '1 day' returning 1)
  select count(*) from gone
$$;
revoke all on function prune_security_log(int) from public;
grant execute on function prune_security_log(int) to rebox_app;
