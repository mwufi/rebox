-- What came of a recheck, so that a failed attempt never looks like a successful one.
-- `attempted_at` (0092) reserves a record; these say that the attempt failed, and how. They are
-- cleared when the record gets new content. An attempt after the last check without them is unfinished.
alter table raw_record add column failed_at timestamptz;
alter table raw_record add column failure text check (failure in ('missing', 'limited', 'unavailable'));
alter table raw_record add constraint raw_record_failure check ((failed_at is null) = (failure is null));

-- After how many days without a check the source reads one record again. 0: it does not, or it is turned
-- off. Null: it runs on its schedule and promises nothing for each record. The worker keeps it up to date.
alter table connector_state add column recheck_days int check (recheck_days >= 0);
