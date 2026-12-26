/**
 * What the client remembers of one session log: only names, times and paths, never the conversation.
 * A draft is plain JSON, so it is kept between runs and a log that grows is read on from where we were.
 */
import { cleanLine } from './redact.js';

export type Agent = 'claude-code' | 'codex';
export const AGENT_NAMES: Record<Agent, string> = { 'claude-code': 'Claude Code', codex: 'Codex' };

export interface PullRequest {
  url: string;
}

export interface Draft {
  agent: Agent;
  id: string;
  /** Set for the log of a subagent: its work counts towards the session that started it. */
  parent?: string;
  /** The session this one was forked or resumed from. */
  continues?: string;
  /** Best first: named by the person, named by the agent, a summary. */
  title?: string;
  titleRank?: number;
  /** The first prompt, cut short. It is sent only when the person asks for it (`titles: "prompts"`). */
  prompt?: string;
  cwd?: string;
  /** The repository's address, when the log itself names it. */
  remote?: string;
  startedAt?: string;
  lastAt?: string;
  branch?: string;
  model?: string;
  prompts: number;
  /** Codex: prompts counted in each of the two ways it records them. */
  recorded?: { event: number; item: number };
  /** Absolute paths of files the agent changed. */
  files: string[];
  prs: PullRequest[];
}

/** Turns the lines of a log into a draft, one line at a time. */
export interface Source {
  agent: Agent;
  /** Where its logs are, unless the person says otherwise. */
  roots(): string[];
  /** Whether a file under a root is a session log. */
  isLog(path: string): boolean;
  start(path: string): Draft;
  line(draft: Draft, row: Record<string, unknown>): void;
}

const MAX_FILES = 2000;
export const TITLE = { person: 3, agent: 2, summary: 1 } as const;

export const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
export const text = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v : undefined);

export const newDraft = (agent: Agent, id: string): Draft => ({ agent, id, prompts: 0, files: [], prs: [] });

export function setTitle(d: Draft, title: unknown, rank: number): void {
  const line = cleanLine(title);
  if (!line || rank < (d.titleRank ?? 0)) return;
  d.title = line;
  d.titleRank = rank;
}

export function seen(d: Draft, at: unknown): void {
  const ms = typeof at === 'string' ? Date.parse(at) : NaN;
  if (Number.isNaN(ms)) return;
  const iso = new Date(ms).toISOString();
  if (!d.startedAt || iso < d.startedAt) d.startedAt = iso;
  if (!d.lastAt || iso > d.lastAt) d.lastAt = iso;
}

export function touched(d: Draft, path: string): void {
  if (d.files.length < MAX_FILES && !d.files.includes(path)) d.files.push(path);
}

export function prompted(d: Draft, prompt: string): void {
  d.prompts++;
  d.prompt ??= cleanLine(prompt, 100) ?? undefined;
}

export function openedPr(d: Draft, url: unknown): void {
  const m = typeof url === 'string' ? /^https:\/\/([a-z0-9.-]+\.[a-z]+)\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)/i.exec(url) : null;
  if (!m) return;
  const clean = `https://${m[1]!.toLowerCase()}/${m[2]}/${m[3]}/pull/${m[4]}`;
  if (!d.prs.some((p) => p.url === clean)) d.prs.push({ url: clean });
}

/** Adds a subagent's work to its session. The title, model and prompts stay the session's own. */
export function absorb(into: Draft, part: Draft): void {
  into.cwd ??= part.cwd;
  into.remote ??= part.remote;
  into.branch ??= part.branch;
  seen(into, part.startedAt);
  seen(into, part.lastAt);
  for (const f of part.files) touched(into, f);
  for (const p of part.prs) openedPr(into, p.url);
}
