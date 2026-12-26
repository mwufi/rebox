-- Old bio parsers used the day the profile was fetched as the day a job ended.
-- Only repair that exact signature. Retain the observation in the original citation,
-- preserve the rank/updated_at and emit an ordinary change so clients can re-read.
update claim c
set value = coalesce(c.value, '{}'::jsonb) || '{"status":"past"}'::jsonb, valid_to = null
from worker w
where w.id = c.worker_id and w.kind = 'parser' and w.owner = 'rebox'
  and w.source in ('x_parse','github_parse') and c.source_ref like w.source || ':%:worked_at:%'
  and c.predicate = 'worked_at' and c.valid_from is null and c.valid_to is not null
  and c.evidence #>> '{0,observed_at}' = to_char(c.valid_to at time zone 'UTC', 'YYYY-MM-DD')
  and c.valid_to = date_trunc('day', c.valid_to, 'UTC')
  and not c.retract;
