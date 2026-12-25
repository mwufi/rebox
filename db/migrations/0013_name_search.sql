-- 0013: name search that stays fast with a million names (CONTRACTS §2a, "Name search").
--
-- Search used to score every name that shares a word or a few letters with the query: on a million
-- people that was tens of thousands of rows for "smith". It now reads a bounded number of
-- candidates, starting with the names that begin with the query, which this index returns in order
-- (an exact match sorts first). A graph that got 0030 before this has a plainer index by this name.
drop index if exists search_name_lower_idx;
create index search_name_lower_idx on search_name (lower(name) text_pattern_ops, entity_id);
