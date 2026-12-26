-- The Wikidata connector has always keyed dated CEO statements by the term
-- start. Carry that existing distinction through the fold, including on replay.
-- Never derive a new period from different dates supplied by unrelated sources.
update claim c
set value = jsonb_build_object('episode', 'wikidata:' || right(c.source_ref, 10))
where c.layer_id = 'public/wikidata' and c.predicate = 'ceo_of'
  and c.object_id is not null and c.value is null and c.valid_from is not null
  and c.source_ref ~ '^wikidata:Q[0-9]+:P169:Q[0-9]+:[0-9]{4}-[0-9]{2}-[0-9]{2}$'
  and right(c.source_ref, 10) = to_char(c.valid_from at time zone 'UTC', 'YYYY-MM-DD');
