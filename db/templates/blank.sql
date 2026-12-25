-- Template "Blank": one kind of entry and one kind of link, to be shaped from the settings.

insert into predicate (id, subject_kinds, object_kind, cardinality, meta) values
  ('name',        '{topic}', null, 'one',  '{"label":"Name","value_type":"text","filterable":true}'),
  ('description', '{topic}', null, 'one',  '{"label":"Description","value_type":"text"}'),
  ('website',     '{topic}', null, 'many', '{"label":"Website","value_type":"url","identity":true,"normalize":"url"}'),
  ('related_to',  '{topic}', '*',  'many', '{"label":"Related to","filterable":true}')
on conflict (id) do update set
  subject_kinds = array(select distinct unnest(predicate.subject_kinds || excluded.subject_kinds) order by 1);
