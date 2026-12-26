-- 0120: handing out the whole public graph in pages (docs/PROTOCOL.md, "Copy"). Both servers have to
-- agree on the order of ids, whatever language their databases sort text by.
create index entity_id_c_idx on entity (id collate "C");
