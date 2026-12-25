-- Template "Research papers": who wrote what, where, and what it builds on. Idempotent; a kind that
-- another template already gave a shared field keeps it. meta keys: see db/seed/0001_vocabulary.sql.

insert into predicate (id, subject_kinds, object_kind, cardinality, meta) values
  ('name',           '{paper,researcher,lab,area}', null, 'one',  '{"label":"Name","value_type":"text","filterable":true}'),
  ('description',    '{paper,researcher,lab,area}', null, 'one',  '{"label":"Description","value_type":"text"}'),
  ('website',        '{paper,researcher,lab}',       null, 'many', '{"label":"Website","value_type":"url","identity":true,"normalize":"url"}'),
  ('wikidata',       '{paper,researcher,lab,area}', null, 'one',  '{"label":"Wikidata","value_type":"text","identity":true,"normalize":"qid"}'),
  ('doi',            '{paper}',      null, 'one',  '{"label":"DOI","value_type":"text","identity":true,"normalize":"exact"}'),
  ('arxiv',          '{paper}',      null, 'one',  '{"label":"arXiv","value_type":"text","identity":true,"normalize":"exact"}'),
  ('orcid',          '{researcher}', null, 'one',  '{"label":"ORCID","value_type":"text","identity":true,"normalize":"exact"}'),
  ('published',      '{paper}',      null, 'one',  '{"label":"First published","value_type":"int","filterable":true}'),
  ('venue',          '{paper}',      null, 'one',  '{"label":"Published in","value_type":"text","filterable":true}'),
  ('authored',       '{researcher}', 'paper',      'many', '{"label":"Wrote","inverse":"Written by","filterable":true}'),
  ('cites',          '{paper}',      'paper',      'many', '{"label":"Cites","inverse":"Cited by","filterable":true}'),
  ('in_area',        '{paper}',      'area',       'many', '{"label":"Area","inverse":"Papers","filterable":true}'),
  ('researched_at',  '{researcher}', 'lab',        'many', '{"label":"Researched at","inverse":"Researchers","props":{"title":"text"},"filterable":true}'),
  ('advised',        '{researcher}', 'researcher', 'many', '{"label":"Advised","inverse":"Advised by","filterable":true}')
on conflict (id) do update set
  subject_kinds = predicate.subject_kinds || array(select k from unnest(excluded.subject_kinds) k where k <> all(predicate.subject_kinds));
