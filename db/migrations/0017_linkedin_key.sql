-- LinkedIn pages get their own normalizer (CONTRACTS §4): https://uk.linkedin.com/in/Dana-Li?trk=x
-- and https://linkedin.com/in/dana-li are one person, so they are stored the same way.
insert into predicate (id, subject_kinds, object_kind, cardinality, meta)
select 'linkedin', '{person,company}', null, 'many', '{"label":"LinkedIn","value_type":"url","identity":true,"normalize":"linkedin"}'
where exists (select 1 from predicate where id = 'worked_at')
on conflict (id) do update set meta = predicate.meta || '{"normalize":"linkedin"}';

-- Row security is forced on claim, so an owner that is not a superuser must ask to see every layer.
select rebox_set_view(array(select id from layer), array(select id from layer));
update claim c set value = to_jsonb(n.value)
from (
  select id, 'https://linkedin.com/' || lower(m[1]) || '/' || lower(m[2]) as value
  from claim, regexp_match(value_text, '^(?:https?://)?(?:[a-z0-9-]+\.)*linkedin\.com/+(in|company|school|showcase)/+([^/?#%\s]+)', 'i') m
  where predicate = 'linkedin' and object_id is null and m is not null
) n
where c.id = n.id and c.value_text <> n.value;
select rebox_set_view('{}', '{}');
