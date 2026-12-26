-- A successful check of unchanged content must never advance claim.updated_at or
-- produce a change event. An unsuccessful attempt is only a retry throttle.
alter table raw_record add column checked_at timestamptz;
alter table raw_record add column attempted_at timestamptz;
create index raw_record_due on raw_record (layer_id, source, (coalesce(checked_at, fetched_at)), external_id);

-- The exact source version that emitted a claim. RLS on both sides of the
-- lookup keeps private checks private, including in a mixed-layer view.
create table claim_origin (
  claim_id bigint primary key references claim(id) on delete cascade,
  layer_id text not null,
  version_at timestamptz not null,
  source text not null,
  external_id text not null,
  content_hash text not null,
  observed_at timestamptz not null,
  source_url text
);
alter table claim_origin enable row level security;
create policy origin_layer on claim_origin
  using (layer_id = any ((select rebox_visible())::text[]))
  with check (layer_id = any ((select rebox_visible())::text[]));
grant select, insert, update, delete on claim_origin to rebox_app;
