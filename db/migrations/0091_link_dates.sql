-- Track when each boundary was learned. A correction to a title, citation, or other
-- metadata must not generate another "left a job" event. For pre-upgrade rows the
-- best available timestamp is the last write.
alter table claim add column start_recorded_at timestamptz;
alter table claim add column end_recorded_at timestamptz;
grant select (start_recorded_at, end_recorded_at) on claim to rebox_app;

create function rebox_link_dates() returns trigger language plpgsql as $$
begin
  if new.object_id is null then return new; end if;
  if tg_op = 'INSERT' or old.valid_from is distinct from new.valid_from or old.retract is distinct from new.retract then
    new.start_recorded_at := case when new.valid_from is not null then clock_timestamp() end;
  elsif old.valid_from is not null and old.start_recorded_at is null then
    new.start_recorded_at := old.updated_at;
  end if;
  if tg_op = 'INSERT' or old.valid_to is distinct from new.valid_to or old.retract is distinct from new.retract then
    new.end_recorded_at := case when new.valid_to is not null then clock_timestamp() end;
  elsif old.valid_to is not null and old.end_recorded_at is null then
    new.end_recorded_at := old.updated_at;
  end if;
  return new;
end $$;
create trigger link_dates before insert or update on claim for each row execute function rebox_link_dates();
