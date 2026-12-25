-- What is wrong with this server right now and has been told to the operator (REBOX_ALERT_URL).
create table problem (
  id      text primary key,
  message text not null,
  since   timestamptz not null default now()
);
