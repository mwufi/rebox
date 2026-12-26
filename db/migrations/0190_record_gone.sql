-- When a source no longer had a record (CONTRACTS §8, "Withdrawals"). Its last version stays indexed, so
-- that nothing reads it into the graph again; a later version of the record clears this.
alter table raw_record add column gone_at timestamptz;
