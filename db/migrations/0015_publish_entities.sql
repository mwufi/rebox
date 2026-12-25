-- A public write can never be blocked by a private layer (CONTRACTS §3, "Private ids").
--
-- `rbx:` ids are derived from public keys (a domain, a handle), so a private layer that minted one
-- first used to own it: the public source that found the same company later was refused, and the
-- refusal told it that somebody tracks that company. Private layers now mint `local:` ids only.
-- For ids minted before that, the public write takes the entity over: only its id and kind become
-- public, which the public source is stating anyway. The private claims about it stay private.
create function rebox_publish_entities(ids text[], layer text) returns void
language plpgsql set search_path = pg_catalog, public, pg_temp as $$
declare
  seen     text := current_setting('app.visible_layers', true);
  writable text := current_setting('app.writable_layers', true);
begin
  if not exists (select 1 from public.layer l where l.id = $2 and l.scope = 'public')
     or not ($2 = any (rebox_writable())) then
    raise exception 'only a write to a public layer can publish entities' using errcode = 'insufficient_privilege';
  end if;
  perform rebox_set_view(array(select l.id from public.layer l), array(select l.id from public.layer l));
  update entity e
     set home_layer = $2,
         -- A merge into something private was a private decision; it must not hide a public entity.
         merged_into = case when exists (select 1 from entity t join public.layer l on l.id = t.home_layer
                                          where t.id = e.merged_into and l.scope = 'public') then e.merged_into end
   where e.id = any ($1) and e.id like 'rbx:%'
     and exists (select 1 from public.layer l where l.id = e.home_layer and l.scope <> 'public');
  perform set_config('app.visible_layers', coalesce(seen, ''), true),
          set_config('app.writable_layers', coalesce(writable, ''), true);
end $$;
