-- Saved tables (CONTRACTS §16): one `view` entity per saved table, in a person's own
-- user/<id>/views layer, or in firm/views for the Team.
insert into predicate (id, subject_kinds, object_kind, cardinality, meta) values
  ('view_name',   '{view}', null, 'one', '{"label":"Name","value_type":"text","private":true}'),
  ('view_kind',   '{view}', null, 'one', '{"label":"Kind shown","value_type":"text","private":true}'),
  ('view_params', '{view}', null, 'one', '{"label":"Filters, order and fields","value_type":"text","private":true}')
on conflict (id) do nothing;
