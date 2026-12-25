-- "Companies in this list" as a filter. Each viewer still sees only the lists they may read.
update predicate set meta = meta || '{"filterable":true}' where id = 'includes';
