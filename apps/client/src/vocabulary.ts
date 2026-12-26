/** The kinds, fields and links this client writes. The server adds what it lacks (docs/PROTOCOL.md §2). */

type Meta = Record<string, unknown>;
const field = (id: string, subject_kinds: string[], label: string, value_type: string, cardinality: 'one' | 'many' = 'one') => ({
  id,
  subject_kinds,
  cardinality,
  meta: { label, value_type, filterable: true } as Meta,
});
const link = (id: string, subject_kinds: string[], object_kind: string, label: string, inverse: string, props?: Meta) => ({
  id,
  subject_kinds,
  object_kind,
  cardinality: 'many' as const,
  meta: { label, inverse, filterable: true, ...(props ? { props } : {}) } as Meta,
});

export const VOCABULARY = {
  kinds: [
    { id: 'session', one: 'Session', many: 'Sessions' },
    { id: 'project', one: 'Project', many: 'Projects' },
    { id: 'repo', one: 'Repo', many: 'Repos' },
    { id: 'pullrequest', one: 'Pull request', many: 'Pull requests' },
  ],
  predicates: [
    field('session_agent', ['session'], 'Agent', 'text'),
    field('session_started_at', ['session'], 'Started', 'date'),
    field('session_last_active_at', ['session'], 'Last active', 'date'),
    field('session_model', ['session'], 'Model', 'text'),
    field('session_branch', ['session'], 'Branch', 'text'),
    field('session_prompts', ['session'], 'Prompts', 'int'),
    field('session_files', ['session'], 'Files changed', 'text', 'many'),
    field('project_folder', ['project'], 'Folder', 'text'),
    link('worked_on', ['session'], 'project', 'Worked on', 'Sessions', { files: 'int' }),
    link('continues', ['session'], 'session', 'Continues', 'Continued by'),
    link('opened_pr', ['session'], 'pullrequest', 'Opened', 'Opened in'),
    link('in_repo', ['project', 'pullrequest'], 'repo', 'Repo', 'In this repo'),
  ],
};
