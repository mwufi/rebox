-- Stored counts for /v0/stats, /v0/workers and the activity charts (CONTRACTS §14). They used to
-- be counted from every claim and the whole change feed on each request, which took seconds on a
-- graph with 10 million links.
--
-- Triggers keep them in step in the transaction that writes the claims; nothing else writes them.
-- `slot` spreads each count over a few rows, so writers running at the same time rarely wait for
-- each other. The count is the sum over the slots.

-- Claims that exist now.
create table claim_count (
  layer_id  text not null,
  worker_id text not null,                 -- '' when the claim names no worker
  predicate text not null,
  slot      smallint not null,
  claims    bigint not null,
  primary key (layer_id, worker_id, predicate, slot)
);
create index claim_count_worker_idx on claim_count (worker_id);

-- Entities that exist now and are not merged into another.
create table entity_count (
  layer_id text not null,                  -- entity.home_layer
  kind     text not null,
  slot     smallint not null,
  entities bigint not null,
  primary key (layer_id, kind, slot)
);

-- What was written each hour (UTC). It is history: deleting a claim later does not change it.
create table activity_hour (
  hour      timestamptz not null,
  layer_id  text not null,
  worker_id text not null,
  kind      text not null,                 -- of the claim's subject, from its id
  slot      smallint not null,
  claims    bigint not null,               -- claim inserts and updates
  entities  bigint not null,               -- subjects that got their first claim
  primary key (hour, layer_id, worker_id, kind, slot)
);
create index activity_hour_worker_idx on activity_hour (worker_id, hour);

-- Not forced, so the triggers (which run as the table owner) can count layers the session cannot see.
alter table claim_count   enable row level security;
alter table entity_count  enable row level security;
alter table activity_hour enable row level security;
create policy claim_count_read   on claim_count   for select using (layer_id = any ((select rebox_visible())::text[]));
create policy entity_count_read  on entity_count  for select using (layer_id = any ((select rebox_visible())::text[]));
create policy activity_hour_read on activity_hour for select using (layer_id = any ((select rebox_visible())::text[]));
-- Dashboards see public layers only.
create policy claim_count_metrics   on claim_count   for select to rebox_metrics using (layer_id like 'public/%');
create policy entity_count_metrics  on entity_count  for select to rebox_metrics using (layer_id like 'public/%');
create policy activity_hour_metrics on activity_hour for select to rebox_metrics using (layer_id like 'public/%');
revoke all on claim_count, entity_count, activity_hour from rebox_app;
grant select on claim_count, entity_count, activity_hour to rebox_app, rebox_metrics;

create function rebox_count_slot() returns smallint language sql stable as $$
  select (pg_backend_pid() % 8)::smallint
$$;

-- Rows are written in key order, so two transactions never wait for each other in a circle.
create function rebox_count_claims() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
begin
  if tg_op = 'INSERT' then
    if not exists (select 1 from new_rows) then return null; end if;
    insert into claim_count as t (layer_id, worker_id, predicate, slot, claims)
    select layer_id, coalesce(worker_id, ''), predicate, rebox_count_slot(), count(*)
    from new_rows group by 1, 2, 3 order by 1, 2, 3
    on conflict (layer_id, worker_id, predicate, slot) do update set claims = t.claims + excluded.claims;
  elsif tg_op = 'UPDATE' then
    if not exists (select 1 from new_rows) then return null; end if;
    insert into claim_count as t (layer_id, worker_id, predicate, slot, claims)
    select layer_id, worker_id, predicate, rebox_count_slot(), sum(n)
    from (select layer_id, coalesce(worker_id, '') as worker_id, predicate, 1 as n from new_rows
          union all
          select layer_id, coalesce(worker_id, ''), predicate, -1 from old_rows) d
    group by 1, 2, 3 having sum(n) <> 0 order by 1, 2, 3
    on conflict (layer_id, worker_id, predicate, slot) do update set claims = t.claims + excluded.claims;
  else
    if not exists (select 1 from old_rows) then return null; end if;
    insert into claim_count as t (layer_id, worker_id, predicate, slot, claims)
    select layer_id, coalesce(worker_id, ''), predicate, rebox_count_slot(), -count(*)
    from old_rows group by 1, 2, 3 order by 1, 2, 3
    on conflict (layer_id, worker_id, predicate, slot) do update set claims = t.claims + excluded.claims;
    return null;
  end if;

  -- A subject is new when the first insert the change feed has for it is one of these claims. For a
  -- public layer only public inserts count, so a private note never hides a public first.
  insert into activity_hour as t (hour, layer_id, worker_id, kind, slot, claims, entities)
  select date_trunc('hour', now(), 'UTC'), n.layer_id, coalesce(n.worker_id, ''), split_part(n.subject, ':', 2),
         rebox_count_slot(), count(*), count(*) filter (where n.id = f.claim_id)
  from new_rows n
  left join lateral (
    select ch.claim_id from change ch
    where tg_op = 'INSERT' and ch.subject = n.subject and ch.op = 'insert'
      and (ch.layer_id like 'public/%' or n.layer_id not like 'public/%')
    order by ch.seq limit 1
  ) f on true
  group by 1, 2, 3, 4 order by 1, 2, 3, 4
  on conflict (hour, layer_id, worker_id, kind, slot)
    do update set claims = t.claims + excluded.claims, entities = t.entities + excluded.entities;
  return null;
end $$;

-- The change rows of a statement are written by a row trigger, so they are there when these run.
create trigger claim_count_insert after insert on claim
  referencing new table as new_rows for each statement execute function rebox_count_claims();
create trigger claim_count_update after update on claim
  referencing old table as old_rows new table as new_rows for each statement execute function rebox_count_claims();
create trigger claim_count_delete after delete on claim
  referencing old table as old_rows for each statement execute function rebox_count_claims();

create function rebox_count_entities() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
begin
  if tg_op = 'INSERT' then
    insert into entity_count as t (layer_id, kind, slot, entities)
    select home_layer, kind, rebox_count_slot(), count(*)
    from new_rows where merged_into is null group by 1, 2 order by 1, 2
    on conflict (layer_id, kind, slot) do update set entities = t.entities + excluded.entities;
  elsif tg_op = 'UPDATE' then
    insert into entity_count as t (layer_id, kind, slot, entities)
    select home_layer, kind, rebox_count_slot(), sum(n)
    from (select home_layer, kind, 1 as n from new_rows where merged_into is null
          union all
          select home_layer, kind, -1 from old_rows where merged_into is null) d
    group by 1, 2 having sum(n) <> 0 order by 1, 2
    on conflict (layer_id, kind, slot) do update set entities = t.entities + excluded.entities;
  else
    insert into entity_count as t (layer_id, kind, slot, entities)
    select home_layer, kind, rebox_count_slot(), -count(*)
    from old_rows where merged_into is null group by 1, 2 order by 1, 2
    on conflict (layer_id, kind, slot) do update set entities = t.entities + excluded.entities;
  end if;
  return null;
end $$;

create trigger entity_count_insert after insert on entity
  referencing new table as new_rows for each statement execute function rebox_count_entities();
create trigger entity_count_update after update on entity
  referencing old table as old_rows new table as new_rows for each statement execute function rebox_count_entities();
create trigger entity_count_delete after delete on entity
  referencing old table as old_rows for each statement execute function rebox_count_entities();

-- With the counts stored, the change feed is read per worker only for its latest writes.
drop index change_worker_at_idx;
create index change_worker_seq_idx on change (worker_id, seq);

-- Backfill (as in 0011: an owner that is not a superuser sees no rows until it asks to).
select rebox_set_view(array(select id from layer), '{}');
insert into claim_count
select layer_id, coalesce(worker_id, ''), predicate, 0, count(*) from claim group by 1, 2, 3;
insert into entity_count
select home_layer, kind, 0, count(*) from entity where merged_into is null group by 1, 2;
insert into activity_hour
with first_public as (
  select distinct on (subject) seq from change
  where op = 'insert' and subject is not null and layer_id like 'public/%' order by subject, seq
), first_any as (
  select distinct on (subject) seq, layer_id from change
  where op = 'insert' and subject is not null order by subject, seq
), firsts as (
  select seq from first_public union select seq from first_any where layer_id not like 'public/%'
)
select date_trunc('hour', ch.at, 'UTC'), ch.layer_id, coalesce(ch.worker_id, ''), split_part(ch.subject, ':', 2), 0,
       count(*), count(f.seq)
from change ch left join firsts f on f.seq = ch.seq
where ch.op in ('insert', 'update') and ch.subject is not null and ch.layer_id is not null
group by 1, 2, 3, 4;
select rebox_set_view('{}', '{}');
analyze claim_count;
analyze entity_count;
analyze activity_hour;
