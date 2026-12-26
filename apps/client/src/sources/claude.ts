/**
 * Claude Code: ~/.claude/projects/<folder>/<session id>.jsonl, and the logs of its subagents in
 * <session id>/subagents/ (in older versions, agent-<id>.jsonl beside the session).
 */
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { isRecord, newDraft, openedPr, prompted, seen, setTitle, text, TITLE, touched, type Draft, type Source } from '../draft.js';

const EDITS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const UUID = /^[0-9a-f]{8}-[0-9a-f-]{27}$/i;

/** What the person typed, or undefined for tool results, slash commands and notes the program adds. */
function promptText(row: Record<string, unknown>): string | undefined {
  if (row.isMeta || row.isSidechain || row.isCompactSummary || !isRecord(row.message)) return undefined;
  const { content } = row.message;
  const words = Array.isArray(content)
    ? content.filter((c) => isRecord(c) && c.type === 'text').map((c) => text((c as Record<string, unknown>).text) ?? '').join('\n')
    : text(content);
  const said = words?.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();
  return said && !/^(?:<[a-z-]+>|\[Request interrupted)/.test(said) ? said : undefined;
}

export const claude: Source = {
  agent: 'claude-code',
  roots: () => [join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects')],

  isLog(path) {
    if (!path.endsWith('.jsonl')) return false;
    const name = basename(path, '.jsonl');
    return UUID.test(name) || name.startsWith('agent-');
  },

  start(path) {
    const name = basename(path, '.jsonl');
    if (UUID.test(name)) return newDraft('claude-code', name);
    const draft = newDraft('claude-code', name);
    const parts = path.split(sep);
    const at = parts.lastIndexOf('subagents');
    // An older subagent log names its session in every line instead.
    draft.parent = at > 0 ? parts[at - 1]! : '';
    return draft;
  },

  line(d, row) {
    const sessionId = text(row.sessionId);
    if (d.parent === '' && sessionId) d.parent = sessionId;
    if (d.parent === undefined) {
      // A fork starts with a copy of the session it came from. That part is already in the other log.
      const from = isRecord(row.forkedFrom) ? text(row.forkedFrom.sessionId) : undefined;
      const copied = from ?? (row.uuid && sessionId && sessionId !== d.id ? sessionId : undefined);
      if (copied && copied !== d.id) {
        d.continues = copied;
        d.cwd ??= text(row.cwd);
        return;
      }
    }

    if (row.type === 'custom-title') return setTitle(d, row.customTitle, TITLE.person);
    if (row.type === 'ai-title') return setTitle(d, row.aiTitle, TITLE.agent);
    if (row.type === 'summary') return setTitle(d, row.summary, TITLE.summary);
    if (row.type === 'pr-link') return openedPr(d, row.prUrl);

    d.cwd ??= text(row.cwd);
    if (row.type !== 'user' && row.type !== 'assistant') return;
    seen(d, row.timestamp);
    const branch = text(row.gitBranch);
    if (branch && branch !== 'HEAD') d.branch = branch;

    if (row.type === 'user') {
      const prompt = promptText(row);
      if (prompt) prompted(d, prompt);
      return;
    }
    if (!isRecord(row.message)) return;
    const model = text(row.message.model);
    if (model && !model.startsWith('<')) d.model = model;
    if (!Array.isArray(row.message.content)) return;
    for (const part of row.message.content) {
      if (!isRecord(part) || part.type !== 'tool_use' || !EDITS.has(String(part.name)) || !isRecord(part.input)) continue;
      const path = text(part.input.file_path) ?? text(part.input.notebook_path);
      const from = text(row.cwd) ?? d.cwd;
      if (path && (isAbsolute(path) || from)) touched(d, resolve(from ?? dirname(path), path));
    }
  },
};
