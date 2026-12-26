-- Template "Authors and books": what a graph of a literature can say. Idempotent; a kind that
-- another template already gave a shared field keeps it. meta keys: see db/seed/0001_vocabulary.sql.

insert into predicate (id, subject_kinds, object_kind, cardinality, meta) values
  ('name',         '{author,book,series,genre,poem,concept}', null, 'one',  '{"label":"Name","value_type":"text","filterable":true}'),
  ('description',  '{author,book,series,genre,poem,concept}', null, 'one',  '{"label":"Description","value_type":"text"}'),
  ('website',      '{author,book,series,poem,concept}',       null, 'many', '{"label":"Website","value_type":"url","identity":true,"normalize":"url"}'),
  ('wikidata',     '{author,book,series,poem,concept}',       null, 'one',  '{"label":"Wikidata","value_type":"text","identity":true,"normalize":"qid"}'),
  ('open_library', '{author,book}',              null, 'one',  '{"label":"Open Library","value_type":"text","identity":true,"normalize":"exact"}'),
  ('born',         '{author}', null, 'one',  '{"label":"Born","value_type":"date","filterable":true}'),
  ('died',         '{author}', null, 'one',  '{"label":"Died","value_type":"date","filterable":true}'),
  ('published',    '{book,poem}', null, 'one',  '{"label":"First published","value_type":"int","filterable":true}'),
  ('language',     '{book,poem}', null, 'one',  '{"label":"Written in","value_type":"text","filterable":true}'),
  ('isbn',         '{book}',   null, 'many', '{"label":"ISBN","value_type":"text","identity":true,"normalize":"exact"}'),
  ('composed',     '{author}',    'poem',    'many', '{"label":"Wrote poem","filterable":true}'),
  ('collected_in', '{poem}',      'book',    'many', '{"label":"Collected in","filterable":true}'),
  ('explores',     '{book,poem}', 'concept', 'many', '{"label":"Explores","filterable":true}'),
  ('related_idea', '{concept}',   'concept', 'many', '{"label":"Related concept","filterable":true}'),
  ('wrote',        '{author}', 'book',   'many', '{"label":"Wrote","filterable":true}'),
  ('translated',   '{author}', 'book',   'many', '{"label":"Translated","filterable":true}'),
  ('influenced',   '{author}', 'author', 'many', '{"label":"Influenced","filterable":true}'),
  ('part_of',      '{book}',   'series', 'many', '{"label":"Part of","props":{"number":"number"},"filterable":true}'),
  ('in_genre',     '{book}',   'genre',  'many', '{"label":"Genre","filterable":true}')
on conflict (id) do update set
  subject_kinds = predicate.subject_kinds || array(select k from unnest(excluded.subject_kinds) k where k <> all(predicate.subject_kinds));
