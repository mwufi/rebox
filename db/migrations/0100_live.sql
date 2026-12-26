-- 0100: following the change feed live (docs/PROTOCOL.md, "Follow").
--
-- `seq` is handed out when a row is written, not when it is saved, so a reader that has seen 11 may
-- have passed a 10 that was still on its way. The transaction's own number settles it: once every
-- transaction below a number is over, nothing below it can appear any more, and reading in the order
-- (tx, seq) up to there misses nothing. Rows from before have no number and are not followed.
alter table change add column tx xid8;
alter table change alter column tx set default pg_current_xact_id();
create index change_tx_seq_idx on change (tx, seq) where tx is not null;
