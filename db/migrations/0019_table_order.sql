-- 0019: a page of a very large table is read from an index in the order it is sorted by, instead of
-- sorting everything first (query-set.ts).

-- Names. search_name_lower_idx (0013) is ordered byte by byte, for "starts with"; this one is in the
-- order people expect.
create index search_name_order_idx on search_name (lower(name), entity_id);

-- Numbers (headcount, amount), as numbers.
create index claim_number_idx on claim (predicate, (case when jsonb_typeof(value) = 'number' then value::numeric end))
  where object_id is null and jsonb_typeof(value) = 'number';

analyze search_name;
