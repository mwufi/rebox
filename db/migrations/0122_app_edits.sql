-- 0122: an app key may change the public graph for its account, or only propose changes (CONTRACTS §19).
alter table app add column edits text not null default 'none' check (edits in ('none', 'suggest', 'publish'));

-- The id each new thing got when a suggestion was accepted, for the program that made it.
alter table suggestion add column entities jsonb;
