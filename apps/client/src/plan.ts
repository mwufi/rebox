/**
 * Decides what the server should hold: which entries, with which facts, seen by whom.
 * Nothing leaves the machine that is not in a plan, so `rebox-client preview` can show all of it.
 */
import { createHash } from 'node:crypto';
import { dirname, relative, sep } from 'node:path';
import { audienceOf, type Audience, type Config } from './config.js';
import { AGENT_NAMES, type Draft } from './draft.js';
import { parseRemote, type Place, type Places, type Repo } from './projects.js';
import { cleanLine, redact } from './redact.js';

export type Visibility = Exclude<Audience, 'off'>;
export type Kind = 'session' | 'project' | 'repo' | 'pullrequest';
export interface LinkTo {
  kind: Kind;
  key: string;
  props?: Record<string, unknown>;
  from?: string;
  to?: string;
}
export interface Entry {
  visibility: Visibility;
  kind: Kind;
  key: string;
  fields: Record<string, string | number | string[] | null>;
  links: Record<string, LinkTo[]>;
}

const MAX_FILES = 100;
const MAX_LINKS = 50;

interface Project {
  key: string;
  name: string;
  repo: Repo | null;
  homes: Set<string>;
  audience: Audience;
}
interface Work {
  draft: Draft;
  key: string;
  home: Project | null;
  /** Files changed in each project, by their names inside it. */
  files: Map<Project, string[]>;
}

const minute = (iso: string) => `${iso.slice(0, 16)}:00Z`;
const second = (iso: string) => `${iso.slice(0, 19)}Z`;
const lastPart = (path: string) => path.split(/[/\\]/).filter(Boolean).at(-1) ?? path;
const sessionKey = (agent: string, id: string) => `${agent}:${id}`;

export function plan(config: Config, places: Places, drafts: readonly Draft[], names: ReadonlyMap<string, string> = new Map()): Entry[] {
  const projects = new Map<string, Project>();
  const projectAt = (place: Place): Project => {
    // The path of a folder without a repository stays here: the server gets a key made from it.
    const key = place.repo?.key ?? `folder:${createHash('sha256').update(`${config.machine}\n${place.home}`).digest('hex').slice(0, 32)}`;
    let p = projects.get(key);
    if (!p) projects.set(key, (p = { key, name: lastPart(place.repo?.name ?? place.home), repo: place.repo, homes: new Set(), audience: 'off' }));
    p.homes.add(place.home).add(place.root);
    return p;
  };

  const work: Work[] = [];
  for (const draft of drafts) {
    // Opened and never used, or warmed up in the background.
    if (!draft.startedAt || (draft.prompts === 0 && draft.files.length === 0)) continue;
    const at = draft.cwd ? places.project(draft.cwd, draft.remote) : null;
    const home = at && projectAt(at);
    const files = new Map<Project, string[]>();
    for (const path of draft.files) {
      const repo = places.repository(dirname(path));
      const where = repo ?? (at && (path + sep).startsWith(at.root + sep) ? at : null);
      // A file outside every project, such as one in ~/.ssh or /tmp, is nobody's business.
      if (!where) continue;
      const p = projectAt(where);
      const name = redact(relative(where.root, path).split(sep).join('/'));
      const list = files.get(p) ?? [];
      if (!list.includes(name)) list.push(name);
      files.set(p, list);
    }
    work.push({ draft, key: sessionKey(draft.agent, draft.id), home, files });
  }
  // Only now is every checkout of a project known, and the narrowest rule wins.
  for (const p of projects.values()) p.audience = audienceOf(config, p.repo?.key ?? null, p.repo ? [...p.homes, ...places.checkouts(p.repo.key)] : p.homes);

  const visible = new Map<string, Visibility>();
  for (const w of work) {
    const audience = w.home ? w.home.audience : config.share.default;
    if (audience !== 'off') visible.set(w.key, audience);
  }

  const shared = new Map<string, Entry>();
  const mine = new Map<string, Entry>();
  const sessions: Entry[] = [];
  /** Adds an entry a session points at. What a team session points at is there for the team. */
  const add = (v: Visibility, entry: Omit<Entry, 'visibility'>) => {
    const id = `${entry.kind} ${entry.key}`;
    if (v === 'team') {
      mine.delete(id);
      if (!shared.has(id)) shared.set(id, { visibility: 'team', ...entry });
    } else if (!shared.has(id) && !mine.has(id)) mine.set(id, { visibility: 'me', ...entry });
  };
  const addRepo = (v: Visibility, r: Repo): LinkTo => {
    add(v, { kind: 'repo', key: r.key, fields: { name: r.name, website: [r.url] }, links: {} });
    return { kind: 'repo', key: r.key };
  };
  const addProject = (v: Visibility, p: Project): LinkTo => {
    const folder = [...p.homes].sort((a, b) => a.length - b.length || (a < b ? -1 : 1))[0]!;
    add(v, {
      kind: 'project',
      key: p.key,
      // Cleared rather than left out for the team: what is left out comes along when an entry moves there.
      fields: { name: cleanLine(p.name) ?? 'Project', project_folder: v === 'me' ? cleanLine(folder, 500) : null },
      links: { in_repo: p.repo ? [addRepo(v, p.repo)] : [] },
    });
    return { kind: 'project', key: p.key };
  };

  for (const { draft: d, key, home, files } of work) {
    const v = visible.get(key);
    if (!v) continue;
    /** A session the team sees names only projects the team sees. A project that is off is named nowhere. */
    const may = (audience: Audience) => audience === 'team' || (audience === 'me' && v === 'me');

    const touched = [...new Set([...(home ? [home] : []), ...files.keys()])].filter((p) => may(p.audience)).slice(0, MAX_LINKS);
    const fileNames = touched.flatMap((p) => (files.get(p) ?? []).map((f) => (p === home ? f : `${p.name}/${f}`)));
    const from = second(d.startedAt!);
    // To the minute, so that a busy session is not a new fact every few seconds.
    const to = minute(d.lastAt!) < from ? from : minute(d.lastAt!);

    const prs: LinkTo[] = [];
    for (const { url } of d.prs) {
      const [, repoUrl, number] = /^(.+)\/pull\/(\d+)$/.exec(url)!;
      const repo = parseRemote(repoUrl!);
      if (!repo || prs.length === MAX_LINKS) continue;
      if (!may(projects.get(repo.key)?.audience ?? audienceOf(config, repo.key, places.checkouts(repo.key)))) continue;
      const prKey = `${repo.key}/pull/${number}`;
      add(v, { kind: 'pullrequest', key: prKey, fields: { name: `${repo.name}#${number}`, website: [url] }, links: { in_repo: [addRepo(v, repo)] } });
      prs.push({ kind: 'pullrequest', key: prKey });
    }

    const before = d.continues && sessionKey(d.agent, d.continues);
    const beforeSeen = before && before !== key ? visible.get(before) : undefined;

    const named = d.title ?? cleanLine(names.get(d.id)) ?? (config.titles === 'prompts' ? d.prompt : undefined);
    sessions.push({
      visibility: v,
      kind: 'session',
      key,
      fields: {
        name: named ?? `${AGENT_NAMES[d.agent]}${home ? ` in ${cleanLine(home.name) ?? 'a project'}` : ''}, ${from.slice(0, 16).replace('T', ' ')} UTC`,
        session_agent: AGENT_NAMES[d.agent],
        session_started_at: from,
        session_last_active_at: to,
        session_model: cleanLine(d.model, 80),
        session_branch: cleanLine(d.branch, 200),
        session_prompts: d.prompts,
        session_files: fileNames.slice(0, MAX_FILES),
      },
      links: {
        worked_on: touched.map((p) => ({ ...addProject(v, p), props: { files: files.get(p)?.length ?? 0 }, from, to })),
        opened_pr: prs,
        continues: beforeSeen && may(beforeSeen) ? [{ kind: 'session', key: before! }] : [],
      },
    });
  }
  return ordered([...shared.values(), ...mine.values(), ...sessions]);
}

const RANK: Record<Kind, number> = { repo: 0, project: 1, pullrequest: 1, session: 2 };

/** What is pointed at comes first, so that a link never names an entry the server has not heard of. */
export function ordered(entries: readonly Entry[]): Entry[] {
  const byKey = new Map(entries.map((e) => [`${e.kind} ${e.key}`, e]));
  const out = new Set<Entry>();
  const visit = (e: Entry, path: Set<Entry>) => {
    if (out.has(e) || path.has(e)) return;
    path.add(e);
    for (const l of Object.values(e.links).flat()) {
      const target = byKey.get(`${l.kind} ${l.key}`);
      if (target && target.visibility === e.visibility) visit(target, path);
    }
    out.add(e);
  };
  // The team's entries first: a private one may point at them, never the other way round.
  const sorted = [...entries].sort((a, b) => (a.visibility === b.visibility ? 0 : a.visibility === 'team' ? -1 : 1) || RANK[a.kind] - RANK[b.kind]);
  for (const e of sorted) visit(e, new Set());
  return [...out];
}
