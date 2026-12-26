-- 0140: template files installed on this graph (docs/TEMPLATES.md): questions that people fill in.
-- The kinds and fields a file brings are in `kind` and `predicate` like all others. Nothing refers to a
-- row here: a saved view holds the whole question.
create table question_template (
  id           text primary key,
  file         json not null,                 -- as it was installed; json keeps the order of its keys
  installed_by text not null,
  installed_at timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
grant select, insert, update on question_template to rebox_app;
