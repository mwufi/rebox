-- Stored merge map (CONTRACTS §7): every merged-away entity and the un-merged entity its
-- merged_into chain ends at. Reads used to rebuild this map from `entity` on every request, which
-- took seconds once 10,000 entities had been merged; now they look up the ids they need.
--
-- entity.merged_into stays the one thing writers set. A trigger keeps this table in step in the
-- same transaction, so nothing else ever writes it (rebox_app can only read).
create table entity_merge (
  member       text primary key references entity on delete cascade,
  parent       text not null references entity on delete cascade,   -- = entity.merged_into
  root         text not null references entity on delete cascade,   -- the end of the chain
  member_layer text not null,                                       -- home layers, for row security
  root_layer   text not null
);
create index entity_merge_root_idx   on entity_merge (root, member);
create index entity_merge_parent_idx on entity_merge (parent);

-- A viewer sees a merge only when both ends are visible: a private entry that points at a public
-- one must not reveal that somebody tracks it. Not forced, so the trigger (which runs as the
-- table owner) can keep rows that the writing session cannot see up to date.
alter table entity_merge enable row level security;
create policy entity_merge_read on entity_merge for select
  using (member_layer = any (rebox_visible()) and root_layer = any (rebox_visible()));
-- `parent` may name a private entity in the middle of a chain, so rebox_app cannot read it.
revoke all on entity_merge from rebox_app;
grant select (member, root) on entity_merge to rebox_app;

create function rebox_sync_merge_map() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  new_root  text;
  new_layer text;
begin
  -- One merge at a time: merging A into B while another session merges B into C would otherwise
  -- leave A pointing at B. Held until commit; each statement below sees what committed before it.
  perform pg_advisory_xact_lock(hashtext('rebox.entity_merge'));

  if tg_op = 'UPDATE' and new.home_layer <> old.home_layer then
    update entity_merge set member_layer = new.home_layer where member = new.id;
    update entity_merge set root_layer   = new.home_layer where root   = new.id;
  end if;
  if tg_op = 'UPDATE' and new.merged_into is not distinct from old.merged_into then
    return null;
  end if;

  -- The root of this entity's group from now on: itself after a split, else its target's root.
  if new.merged_into is null then
    new_root := new.id;
    new_layer := new.home_layer;
    delete from entity_merge where member = new.id;
  else
    if exists (
      with recursive above(id) as (
        select new.merged_into
        union
        select m.parent from entity_merge m join above a on m.member = a.id
      )
      select 1 from above where id = new.id
    ) then
      raise exception 'merging % into % would make a cycle', new.id, new.merged_into
        using errcode = 'check_violation';
    end if;
    select root, root_layer into new_root, new_layer from entity_merge where member = new.merged_into;
    if not found then
      new_root := new.merged_into;
      select home_layer into new_layer from entity where id = new.merged_into;
      if new_layer is null then
        raise exception 'cannot merge % into %: the target is not visible', new.id, new.merged_into
          using errcode = 'check_violation';
      end if;
    end if;
    insert into entity_merge (member, parent, root, member_layer, root_layer)
    values (new.id, new.merged_into, new_root, new.home_layer, new_layer)
    on conflict (member) do update set parent = excluded.parent, root = excluded.root, root_layer = excluded.root_layer;
  end if;

  -- Everything merged into this entity, directly or through others, moves with it.
  with recursive below(member) as (
    select member from entity_merge where parent = new.id
    union
    select m.member from entity_merge m join below b on m.parent = b.member
  )
  update entity_merge m set root = new_root, root_layer = new_layer
  from below b where m.member = b.member;
  return null;
end $$;

create trigger entity_merge_map_insert after insert on entity
  for each row when (new.merged_into is not null) execute function rebox_sync_merge_map();
create trigger entity_merge_map_update after update of merged_into, home_layer on entity
  for each row when (new.merged_into is distinct from old.merged_into or new.home_layer <> old.home_layer)
  execute function rebox_sync_merge_map();

-- Backfill. Row security is forced on entity, so a migration run by an owner that is not a
-- superuser (RDS) sees no rows until it asks to see every layer.
select rebox_set_view(array(select id from layer), '{}');
insert into entity_merge (member, parent, root, member_layer, root_layer)
with recursive chain(member, parent, root, depth) as (
  select id, merged_into, merged_into, 1 from entity where merged_into is not null
  union all
  select c.member, c.parent, e.merged_into, c.depth + 1
  from chain c join entity e on e.id = c.root
  where e.merged_into is not null and c.depth < 1000
)
select c.member, c.parent, c.root, m.home_layer, r.home_layer
from chain c join entity m on m.id = c.member join entity r on r.id = c.root
where r.merged_into is null;
select rebox_set_view('{}', '{}');
analyze entity_merge;
