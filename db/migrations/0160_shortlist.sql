-- How a pipeline is shown to everyone in its space (CONTRACTS §21): as a board of stages, or as a
-- list that has each entry once. A team's shortlist is a pipeline shown as a list.
alter table crm_pipeline add column layout text not null default 'board' check (layout in ('board', 'list'));
