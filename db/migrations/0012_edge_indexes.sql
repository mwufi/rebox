-- Edge pages for entries with very many links (CONTRACTS §2a). The other side joins the two edge
-- indexes, so a page of a hub's edges is read in order and stops when it is full, and layer_id
-- comes along, so row security and counts are answered from the index alone.
create index claim_out_idx on claim (subject, predicate, object_id) include (layer_id);
create index claim_in_idx  on claim (object_id, predicate, subject) include (layer_id) where object_id is not null;
drop index claim_subject_idx;
drop index claim_object_idx;

-- "Everybody with an edge of this kind" (a query with no target, a sort by edge count). The C
-- collation keeps it out of every other plan: an ordinary `predicate = $1` cannot use it, so a
-- lookup of one entity's edges never ends up reading all edges of the predicate because the
-- planner's statistics are behind. Queries that want it write `predicate collate "C" = $1`.
create index claim_edge_predicate_idx on claim (predicate collate "C") where object_id is not null;

-- Which kinds of incoming edges carry dates, for the timeline of an entry whose links mostly do not.
create index claim_dated_in_idx on claim (object_id, predicate)
  where object_id is not null and (valid_from is not null or valid_to is not null);

-- Work out the viewer's layers once per statement instead of once per row.
alter policy claim_read  on claim        using (layer_id   = any ((select rebox_visible())::text[]));
alter policy entity_read on entity       using (home_layer = any ((select rebox_visible())::text[]));
alter policy entity_merge_read on entity_merge
  using (member_layer = any ((select rebox_visible())::text[]) and root_layer = any ((select rebox_visible())::text[]));
