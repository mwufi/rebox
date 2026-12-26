-- One document can describe several distinct periods of the same relationship.
-- The empty period leaves every existing attribute and ordinary edge key unchanged.
create function rebox_episode(other_id text, props jsonb) returns text
  language sql immutable parallel safe as $$
    select case when other_id is not null and jsonb_typeof(props->'episode') = 'string'
                then props->>'episode' else '' end
  $$;

create unique index claim_period_uq on claim
  (layer_id, source_ref, subject, predicate, coalesce(object_id, ''), rebox_episode(object_id, value));
drop index claim_identity_uq;
alter index claim_period_uq rename to claim_identity_uq;
