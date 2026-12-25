-- Template "Funds and rounds": who put how much into which round, on top of "People and companies".

insert into predicate (id, subject_kinds, object_kind, cardinality, meta) values
  ('name',         '{fund,round}', null, 'one',  '{"label":"Name","value_type":"text","filterable":true}'),
  ('description',  '{fund,round}', null, 'one',  '{"label":"Description","value_type":"text"}'),
  ('website',      '{fund}',       null, 'many', '{"label":"Website","value_type":"url","identity":true,"normalize":"url"}'),
  ('url',          '{round}',      null, 'one',  '{"label":"URL","value_type":"url","identity":true,"normalize":"url"}'),
  ('stage',        '{round}',      null, 'one',  '{"label":"Stage","value_type":"text","filterable":true,"options":["Pre-seed","Seed","Series A","Series B","Series C","Series D or later","Debt","Secondary"]}'),
  ('amount',       '{round}',      null, 'one',  '{"label":"Amount","value_type":"number","format":"currency","currency":"USD","filterable":true}'),
  ('post_money',   '{round}',      null, 'one',  '{"label":"Post-money valuation","value_type":"number","format":"currency","currency":"USD","filterable":true}'),
  ('announced',    '{round}',      null, 'one',  '{"label":"Announced","value_type":"date","filterable":true}'),
  ('fund_size',    '{fund}',       null, 'one',  '{"label":"Fund size","value_type":"number","format":"currency","currency":"USD","filterable":true}'),
  ('vintage_year', '{fund}',       null, 'one',  '{"label":"Vintage","value_type":"int","filterable":true}'),
  ('managed_by',   '{fund}',       'company', 'many', '{"label":"Managed by","inverse":"Funds","filterable":true}'),
  ('raised',       '{company}',    'round',   'many', '{"label":"Raised","inverse":"Raised by","filterable":true}'),
  ('led',          '{fund,company,person}', 'round', 'many', '{"label":"Led","inverse":"Led by","filterable":true}'),
  ('took_part_in', '{fund,company,person}', 'round', 'many', '{"label":"Took part in","inverse":"Also invested","filterable":true}')
on conflict (id) do update set
  subject_kinds = predicate.subject_kinds || array(select k from unnest(excluded.subject_kinds) k where k <> all(predicate.subject_kinds));
