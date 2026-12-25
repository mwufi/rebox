-- Row security on the working tables (CONTRACTS §2, "Working tables"). They hold what a source
-- sent, what the resolver saw and which entries may be the same: names and keys, without a rule
-- about who may read them. That was harmless while every bot wrote public layers only.
--
-- Every row now says which layer it was made for. 'public' means it was made from public layers
-- alone, and anyone who may use the table may read it; any other value is a layer id, and only a
-- view that sees that layer reads the row.

-- The layer of a row that does not name one: 'public', or the private layer the session can see.
-- A session that sees several has to say which one, so a forgotten layer can never publish a row.
create function rebox_work_layer() returns text language plpgsql stable as $$
declare
  private text[] := array(select id from layer where scope <> 'public' and id = any (rebox_visible()));
begin
  if cardinality(private) > 1 then
    raise exception 'this session sees several private layers; name the layer_id of the row'
      using errcode = 'invalid_parameter_value';
  end if;
  return coalesce(private[1], 'public');
end $$;

alter table resolution_log add column layer_id text not null default 'public';
alter table review_item    add column layer_id text not null default 'public';
alter table frontier       add column layer_id text not null default 'public';
alter table raw_record     add column layer_id text not null default 'public';

-- Rows about an entry that lives in a private layer belong to that layer.
select rebox_set_view(array(select id from layer), '{}');
update resolution_log r set layer_id = e.home_layer
  from entity e join layer l on l.id = e.home_layer
 where e.id = r.entity_id and l.scope <> 'public';
update review_item r set layer_id = p.layer_id
  from (select i.id, min(e.home_layer) as layer_id
          from review_item i join entity e on e.id = any (i.entity_ids) join layer l on l.id = e.home_layer
         where l.scope <> 'public' group by i.id) p
 where p.id = r.id;
select rebox_set_view('{}', '{}');

alter table resolution_log alter column layer_id set default rebox_work_layer();
alter table review_item    alter column layer_id set default rebox_work_layer();
alter table frontier       alter column layer_id set default rebox_work_layer();
alter table raw_record     alter column layer_id set default rebox_work_layer();

-- A private source may hold the same key as a public one without either noticing.
alter table frontier   drop constraint frontier_pkey,   add primary key (layer_id, source, key);
alter table raw_record drop constraint raw_record_pkey, add primary key (layer_id, source, external_id);

do $$
declare t text;
begin
  foreach t in array array['resolution_log', 'review_item', 'frontier', 'raw_record'] loop
    execute format('alter table %I enable row level security', t);
    execute format($p$create policy %I on %I
      using (layer_id = 'public' or layer_id = any ((select rebox_visible())::text[]))
      with check (layer_id = 'public' or layer_id = any ((select rebox_visible())::text[]))$p$, t || '_layer', t);
  end loop;
end $$;

-- The change feed names the subject, predicate and object of every write. Readers already filtered
-- it by layer; now a reader that forgets to cannot leak. Rows without a layer are merges, which
-- only public entries have. Nobody edits it: rows come from the claim trigger and from merges.
alter table change enable row level security;
create policy change_read   on change for select
  using (layer_id is null or layer_id = any ((select rebox_visible())::text[]));
create policy change_insert on change for insert
  with check (layer_id is null or layer_id = any ((select rebox_writable())::text[]));
create policy change_metrics on change for select to rebox_metrics using (layer_id like 'public/%');
