/** Codex: ~/.codex/sessions/<yyyy>/<mm>/<dd>/rollout-<time>-<session id>.jsonl, and archived_sessions/. */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { isRecord, newDraft, prompted, seen, setTitle, text, TITLE, touched, type Draft, type Source } from '../draft.js';

const LOG = /^rollout-.*?([0-9a-f]{8}-[0-9a-f-]{27})\.jsonl$/i;
const home = () => process.env.CODEX_HOME || join(homedir(), '.codex');

/** The files a patch names, wherever it sits in a tool call's arguments. */
function patched(d: Draft, words: unknown): void {
  if (typeof words !== 'string' || !words.includes('*** Begin Patch')) return;
  let body = words;
  if (/^\s*[{[]/.test(words)) {
    try {
      body = strings(JSON.parse(words)).join('\n');
    } catch {
      // Not JSON after all: read it as it is.
    }
  }
  for (const m of body.matchAll(/^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/gm)) changed(d, m[1]!.trim());
}

const strings = (v: unknown): string[] =>
  typeof v === 'string' ? [v] : Array.isArray(v) ? v.flatMap(strings) : isRecord(v) ? Object.values(v).flatMap(strings) : [];

function changed(d: Draft, path: string): void {
  if (isAbsolute(path) || d.cwd) touched(d, resolve(d.cwd ?? '/', path));
}

/** Files by name, each with what happened to it. */
function changes(d: Draft, files: unknown): void {
  if (!isRecord(files)) return;
  for (const [path, change] of Object.entries(files)) {
    changed(d, path);
    const to = isRecord(change) ? text(change.move_path) : undefined;
    if (to) changed(d, to);
  }
}

/** Newer versions record a prompt as an item, older ones as an event, and some logs may have both: the larger count holds. */
function asked(d: Draft, how: 'event' | 'item', prompt: string): void {
  const n = (d.recorded ??= { event: 0, item: 0 });
  n[how]++;
  if (n[how] > d.prompts) prompted(d, prompt);
}

export const codex: Source = {
  agent: 'codex',
  roots: () => [join(home(), 'sessions'), join(home(), 'archived_sessions')],
  isLog: (path) => LOG.test(basename(path)),
  start: (path) => newDraft('codex', LOG.exec(basename(path))![1]!),

  line(d, row) {
    const p = isRecord(row.payload) ? row.payload : {};
    if (row.type === 'session_meta') {
      // A fork repeats the first line of the session it came from.
      if (text(p.id) !== d.id) return;
      seen(d, p.timestamp);
      d.cwd ??= text(p.cwd);
      if (isRecord(p.git)) {
        d.branch ??= text(p.git.branch);
        d.remote ??= text(p.git.repository_url);
      }
      const from = text(p.forked_from_id);
      if (from) d.continues = from;
      const spawn = isRecord(p.source) && isRecord(p.source.subagent) && isRecord(p.source.subagent.thread_spawn) ? p.source.subagent.thread_spawn : {};
      const parent = text(spawn.parent_thread_id);
      if (parent) {
        d.parent = parent;
        delete d.continues;
      }
      return;
    }
    seen(d, row.timestamp);
    if (row.type === 'turn_context') {
      d.cwd ??= text(p.cwd);
      d.model = text(p.model) ?? d.model;
    } else if (row.type === 'event_msg') {
      const item = p.type === 'item_completed' && isRecord(p.item) ? p.item : {};
      if (p.type === 'user_message' && text(p.message)) asked(d, 'event', p.message as string);
      else if (item.type === 'UserMessage') {
        const said = (Array.isArray(item.content) ? item.content : []).map((c) => (isRecord(c) ? text(c.text) : undefined)).filter(Boolean).join('\n');
        // A picture alone is a prompt too.
        if (Array.isArray(item.content) && item.content.length) asked(d, 'item', said);
      } else if (item.type === 'FileChange' && item.status !== 'failed' && item.status !== 'declined') changes(d, item.changes);
      else if (p.type === 'thread_name_updated') setTitle(d, p.thread_name, TITLE.agent);
      else if (p.type === 'patch_apply_end' && p.success !== false) changes(d, p.changes);
    } else if (row.type === 'response_item') {
      if (p.type === 'custom_tool_call') patched(d, p.input);
      else if (p.type === 'function_call') patched(d, p.arguments);
    }
  },
};

/** The names Codex keeps beside its logs, by session id. */
export function codexNames(): Map<string, string> {
  const names = new Map<string, string>();
  let lines: string[];
  try {
    lines = readFileSync(join(home(), 'session_index.jsonl'), 'utf8').split('\n');
  } catch {
    return names;
  }
  for (const line of lines) {
    try {
      const row: unknown = JSON.parse(line);
      if (isRecord(row) && text(row.id) && text(row.thread_name)) names.set(row.id as string, row.thread_name as string);
    } catch {
      // An unfinished last line.
    }
  }
  return names;
}
