-- search_name keeps one name per entry and layer. When a layer had named an entry twice (two records of
-- one source) and took one name back, the entry had no name in search any more. Now the newest name
-- that is left takes its place.
create or replace function rebox_sync_search_name() returns trigger language plpgsql as $$
begin
  if tg_op in ('INSERT', 'UPDATE') and new.predicate = 'name' and new.layer_id like 'public/%'
     and not new.retract and new.value_text is not null then
    if tg_op = 'UPDATE' and (old.subject, old.layer_id) is distinct from (new.subject, new.layer_id) then
      delete from search_name where entity_id = old.subject and layer_id = old.layer_id;
    end if;
    insert into search_name (entity_id, layer_id, name) values (new.subject, new.layer_id, new.value_text)
    on conflict (entity_id, layer_id) do update set name = excluded.name;
  elsif tg_op in ('UPDATE', 'DELETE') and old.predicate = 'name' and old.layer_id like 'public/%' then
    delete from search_name where entity_id = old.subject and layer_id = old.layer_id;
    insert into search_name (entity_id, layer_id, name)
    select c.subject, c.layer_id, c.value_text from claim c
     where c.subject = old.subject and c.predicate = 'name' and c.layer_id = old.layer_id
       and not c.retract and c.value_text is not null
     order by c.updated_at desc, c.id desc limit 1;
  end if;
  return null;
end $$;

-- The ones that went missing.
insert into search_name (entity_id, layer_id, name)
select distinct on (c.subject, c.layer_id) c.subject, c.layer_id, c.value_text from claim c
 where c.predicate = 'name' and c.layer_id like 'public/%' and not c.retract and c.value_text is not null
 order by c.subject, c.layer_id, c.updated_at desc, c.id desc
on conflict (entity_id, layer_id) do nothing;
