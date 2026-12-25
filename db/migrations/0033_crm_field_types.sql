-- More kinds of Team fields: email, phone, percent, rating, several entries. A field that holds
-- entries can be limited to one kind, and can have a name for the other side ("Referred by" on a
-- deal is "Deals they referred" on the person).
alter table crm_field drop constraint crm_field_type_check;
alter table crm_field add constraint crm_field_type_check
  check (type in ('text','number','currency','percent','rating','date','checkbox','select','multi_select','member','entry','entries','url','email','phone'));
alter table crm_field
  add column target_kind text,
  add column inverse_name text,
  add constraint crm_field_target_check check ((target_kind is null and inverse_name is null) or type in ('entry', 'entries'));

-- The entries that values hold, one row each, so that an entry's page can find what points at it: under
-- row-level security Postgres does not use an index on jsonb. A trigger on crm_value fills it.
create table crm_link (
  layer_id  text not null references layer on delete cascade,
  field_id  text not null,
  subject   text not null,                    -- entity or card that has the value
  entity_id text not null,
  primary key (field_id, subject, entity_id),
  foreign key (field_id, subject) references crm_value on update cascade on delete cascade
);
create index crm_link_entity_idx on crm_link (layer_id, entity_id);
alter table crm_link enable row level security;
alter table crm_link force row level security;
create policy crm_link_read on crm_link for select using (layer_id = any (rebox_visible()));
create policy crm_link_insert on crm_link for insert with check (layer_id = any (rebox_writable()));
create policy crm_link_update on crm_link for update using (layer_id = any (rebox_writable())) with check (layer_id = any (rebox_writable()));
create policy crm_link_delete on crm_link for delete using (layer_id = any (rebox_writable()));
grant select, insert, update, delete on crm_link to rebox_app;

create function crm_value_links() returns trigger language plpgsql as $$
begin
  if not exists (select 1 from crm_field f where f.id = new.field_id and f.type in ('entry', 'entries')) then
    return null;
  end if;
  if tg_op = 'UPDATE' then
    delete from crm_link where field_id = new.field_id and subject = new.subject;
  end if;
  insert into crm_link (layer_id, field_id, subject, entity_id)
  select distinct new.layer_id, new.field_id, new.subject, e.id
  from jsonb_array_elements_text(case jsonb_typeof(new.value) when 'array' then new.value else jsonb_build_array(new.value) end) as e(id);
  return null;
end $$;
create trigger crm_value_links_insert after insert on crm_value for each row
  when (jsonb_typeof(new.value) in ('string', 'array')) execute function crm_value_links();
create trigger crm_value_links_update after update of value on crm_value for each row
  when (jsonb_typeof(new.value) in ('string', 'array') and new.value is distinct from old.value) execute function crm_value_links();

select rebox_set_view(array(select id from layer), array(select id from layer));
insert into crm_link (layer_id, field_id, subject, entity_id)
select v.layer_id, v.field_id, v.subject, v.value #>> '{}' from crm_value v join crm_field f on f.id = v.field_id where f.type = 'entry';
select rebox_set_view('{}', '{}');
