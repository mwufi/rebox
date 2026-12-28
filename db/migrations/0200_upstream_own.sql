-- 0200: a graph hands out only what it says itself (docs/PROTOCOL.md, "Copy").
--
-- An entry it has something to say about, but no name for, comes with the name another graph gave it.
-- Such a borrowed name is written by a bot of its own with no trust, so anyone who names the entry wins.
alter table upstream add column names_worker_id text references worker;
-- Which way of handing out the copy was read with. When the other graph has a newer one, all of it is
-- read again: what it used to pass on from others is taken out, which no change there tells about.
alter table upstream add column copy_format int not null default 1;
