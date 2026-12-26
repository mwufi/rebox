-- Template "Companies and products": what a company is, what it was valued at and what it makes, on top
-- of "Funds and rounds".

insert into predicate (id, subject_kinds, object_kind, cardinality, meta) values
  ('name',            '{product}',               null, 'one',  '{"label":"Name","value_type":"text","filterable":true}'),
  ('description',     '{product}',               null, 'one',  '{"label":"Description","value_type":"text"}'),
  ('website',         '{product}',               null, 'many', '{"label":"Website","value_type":"url","identity":true,"normalize":"url"}'),
  -- the id a record has on Cosign: two different ones are never the same thing
  ('cosign_id',       '{company,round,product}', null, 'one',  '{"label":"Cosign id","value_type":"text","identity":true,"normalize":"exact"}'),
  ('company_type',    '{company}',               null, 'one',  '{"label":"Type","value_type":"text","filterable":true,"options":["Company","Investment firm"]}'),
  -- a range such as "11-50", where only that is known; headcount is a number
  ('company_size',    '{company}',               null, 'one',  '{"label":"Company size","value_type":"text","filterable":true}'),
  ('industry',        '{company}',               null, 'many', '{"label":"Industry","value_type":"text","filterable":true}'),
  -- what was said, and whether that counts the new money; post_money is only for what is surely that
  ('valuation',       '{round}',                 null, 'one',  '{"label":"Valuation","value_type":"number","format":"currency","currency":"USD","filterable":true}'),
  ('valuation_basis', '{round}',                 null, 'one',  '{"label":"Valuation is","value_type":"text","filterable":true,"options":["Pre-money","Post-money","Not stated"]}'),
  ('makes',           '{company}',               'product', 'many', '{"label":"Makes","inverse":"Made by","filterable":true}'),
  ('part_of_product', '{product}',               'product', 'many', '{"label":"Part of","inverse":"Includes","filterable":true}'),
  ('built_with',      '{product}',               'product', 'many', '{"label":"Built with","inverse":"Used in","filterable":true}')
on conflict (id) do update set
  subject_kinds = predicate.subject_kinds || array(select k from unnest(excluded.subject_kinds) k where k <> all(predicate.subject_kinds));

-- Stages that "Funds and rounds" does not have, after the ones there are.
update predicate p set meta = jsonb_set(p.meta, '{options}', (p.meta->'options') || more.options)
  from (select jsonb_agg(o order by n) as options
          from unnest(array['Growth', 'Tender offer', 'IPO', 'Other']) with ordinality as x(o, n)
         where not coalesce((select q.meta->'options' ? o from predicate q where q.id = 'stage'), true)) more
 where p.id = 'stage' and more.options is not null;
