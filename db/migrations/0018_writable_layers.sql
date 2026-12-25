-- 0018: changing a few facts in a layer must not read the whole layer.
--
-- With a plain function call in the policy, Postgres guesses the number of rows from the layer's name.
-- A layer that is small next to the graph is not in its statistics, so it guessed one row, read the
-- layer from start to end for every fact, and an import into a Team with 10,000 contacts took seconds
-- per batch. A subquery (as in the read policies, 0004) leaves the name out of the guess.
alter policy claim_update on claim
  using (layer_id = any ((select rebox_writable())::text[]))
  with check (layer_id = any ((select rebox_writable())::text[]));
alter policy claim_delete on claim using (layer_id = any ((select rebox_writable())::text[]));
alter policy entity_update on entity
  using (home_layer = any ((select rebox_writable())::text[]))
  with check (home_layer = any ((select rebox_writable())::text[]));
alter policy entity_delete on entity using (home_layer = any ((select rebox_writable())::text[]));
