-- Template "Groups and events": who comes to what, and who runs it. Idempotent; a kind that
-- another template already gave a shared field keeps it. meta keys: see db/seed/0001_vocabulary.sql.

insert into predicate (id, subject_kinds, object_kind, cardinality, meta) values
  ('name',         '{person,group,event,place}', null, 'one',  '{"label":"Name","value_type":"text","filterable":true}'),
  ('description',  '{person,group,event,place}', null, 'one',  '{"label":"Description","value_type":"text"}'),
  ('website',      '{person,group,event}',       null, 'many', '{"label":"Website","value_type":"url","identity":true,"normalize":"url"}'),
  ('url',          '{event}',        null, 'one',  '{"label":"URL","value_type":"url","identity":true,"normalize":"url"}'),
  ('starts',       '{event}',        null, 'one',  '{"label":"Starts","value_type":"date","filterable":true}'),
  ('event_type',   '{event}',        null, 'one',  '{"label":"Type","value_type":"text","filterable":true,"options":["Meetup","Talk","Workshop","Dinner","Conference","Online"]}'),
  ('interests',    '{person,group}', null, 'many', '{"label":"Interests","value_type":"text","filterable":true}'),
  ('belongs_to',   '{person}',       'group', 'many', '{"label":"Belongs to","inverse":"Members","props":{"role":"text"},"filterable":true}'),
  ('hosted',       '{person,group}', 'event', 'many', '{"label":"Hosted","inverse":"Hosted by","filterable":true}'),
  ('spoke_at',     '{person}',       'event', 'many', '{"label":"Spoke at","inverse":"Speakers","props":{"title":"text"},"filterable":true}'),
  ('attended',     '{person}',       'event', 'many', '{"label":"Attended","props":{"role":"text"},"filterable":true}'),
  ('held_at',      '{event}',        'place', 'many', '{"label":"Held at","inverse":"Held here","filterable":true}'),
  ('knows',        '{person}',       'person', 'many', '{"label":"Knows","props":{"strength":"number"},"private":true}')
on conflict (id) do update set
  subject_kinds = predicate.subject_kinds || array(select k from unnest(excluded.subject_kinds) k where k <> all(predicate.subject_kinds));
