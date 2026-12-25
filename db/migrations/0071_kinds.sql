-- What a graph calls its kinds, and which it no longer offers (CONTRACTS §7). A kind still exists
-- once a predicate names it; one without a row here goes by its id.
create table kind (
  id     text primary key check (id ~ '^[a-z]+$'),
  one    text not null check (length(one) between 1 and 60),
  many   text not null check (length(many) between 1 and 60),
  hidden boolean not null default false
);
grant select, insert, update on kind to rebox_app;
