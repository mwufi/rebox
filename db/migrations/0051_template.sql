-- The starter templates this graph uses, so an upgrade can add what is new in them.
create table template (
  id text primary key,
  at timestamptz not null default now()
);
-- Until now every graph was seeded with the people vocabulary.
insert into template (id) select 'people' where exists (select 1 from predicate where id = 'worked_at');
grant select, insert on template to rebox_app;
