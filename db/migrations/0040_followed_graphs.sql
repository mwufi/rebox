-- The graphs a person follows (CONTRACTS §16): one `graph` entity per graph in their own
-- user/<id>/graphs layer, so the list comes back wherever they sign in. Never a token.
insert into predicate (id, subject_kinds, object_kind, cardinality, meta) values
  ('graph_address', '{graph}', null, 'one', '{"label":"Address","value_type":"text","private":true}'),
  ('graph_id',      '{graph}', null, 'one', '{"label":"Permanent id","value_type":"text","private":true}'),
  ('graph_name',    '{graph}', null, 'one', '{"label":"Name","value_type":"text","private":true}')
on conflict (id) do nothing;
