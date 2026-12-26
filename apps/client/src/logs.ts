/** Reads session logs, and only what was added since the last time. */
import { createReadStream, statSync, type Stats } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expand, type Config } from './config.js';
import { absorb, isRecord, type Draft, type Source } from './draft.js';
import { readJson, stateDir, writePrivate } from './files.js';
import { Places, type Place } from './projects.js';
import { claude } from './sources/claude.js';
import { codex } from './sources/codex.js';

interface LogFile {
  size: number;
  mtime: number;
  inode: number;
  /** Bytes read so far, up to the end of a line. */
  offset: number;
  draft: Draft;
}
interface Saved {
  /** Raise FORMAT when a source starts to read something new: every log is then read again. */
  format: number;
  files: Record<string, LogFile>;
  places: Record<string, Place>;
}
const FORMAT = 1;
const NEWLINE = 10;

export class Logs {
  private readonly path = join(stateDir(), 'logs.json');
  private readonly saved: Saved;
  readonly places: Places;
  private dirty = false;

  constructor() {
    const saved = readJson<Saved>(this.path) ?? { format: FORMAT, files: {}, places: {} };
    if (saved.format !== FORMAT) {
      // A log that is gone cannot be read again, so what we knew about it stays.
      for (const f of Object.values(saved.files)) Object.assign(f, { size: -1, offset: 0, inode: -1 });
      saved.format = FORMAT;
    }
    this.saved = saved;
    this.places = new Places(saved.places);
  }

  /** Looks at every log, or only at the ones named. Returns how many had something new. */
  async scan(config: Config, only?: Iterable<string>): Promise<number> {
    let changed = 0;
    for (const { source, root } of roots(config)) {
      const paths = only ? [...only].filter((p) => p.startsWith(root)) : await list(root);
      for (const path of paths) if (source.isLog(path) && (await this.read(source, path))) changed++;
    }
    if (changed) this.dirty = true;
    return changed;
  }

  private async read(source: Source, path: string): Promise<boolean> {
    let stat: Stats;
    try {
      stat = statSync(path);
    } catch {
      // Claude Code deletes old logs. The session still happened, so it stays in the graph.
      return false;
    }
    const before = this.saved.files[path];
    if (before && before.size === stat.size && before.mtime === stat.mtimeMs) return false;
    const goOn = before && before.inode === stat.ino && stat.size >= before.offset;
    const file: LogFile = {
      size: stat.size,
      mtime: stat.mtimeMs,
      inode: stat.ino,
      offset: goOn ? before.offset : 0,
      draft: goOn ? before.draft : source.start(path),
    };
    try {
      for await (const { line, end } of lines(path, file.offset)) {
        file.offset = end;
        let row: unknown;
        try {
          row = JSON.parse(line);
        } catch {
          continue;
        }
        if (isRecord(row)) source.line(file.draft, row);
      }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT' && code !== 'EACCES' && code !== 'EPERM') throw err;
      return false;
    }
    this.saved.files[path] = file;
    return true;
  }

  /** One draft for each session, with the work of its subagents in it. */
  drafts(): Draft[] {
    const sessions = new Map<string, Draft>();
    const parts: Draft[] = [];
    const parentOf = new Map<string, string>();
    const id = (d: Draft, of = d.id) => `${d.agent}:${of}`;
    for (const { draft } of Object.values(this.saved.files)) {
      if (draft.parent !== undefined) {
        parts.push(draft);
        parentOf.set(id(draft), id(draft, draft.parent));
        continue;
      }
      // A log that moved to an archive is there twice: the longer one counts.
      const twin = sessions.get(id(draft));
      if (!twin || (draft.lastAt ?? '') > (twin.lastAt ?? '')) sessions.set(id(draft), draft);
    }
    const out = new Map([...sessions].map(([key, d]) => [key, structuredClone(d)]));
    for (const part of parts) {
      let to = parentOf.get(id(part))!;
      for (let hops = 0; hops < 10 && parentOf.has(to); hops++) to = parentOf.get(to)!;
      const parent = out.get(to);
      if (parent) absorb(parent, part);
    }
    return [...out.values()];
  }

  save(): void {
    if (!this.dirty && !this.places.learned) return;
    writePrivate(this.path, JSON.stringify(this.saved));
    this.dirty = this.places.learned = false;
  }
}

export function roots(config: Config): { source: Source; root: string }[] {
  const all = [
    ...[...claude.roots(), ...config.folders.claude].map((root) => ({ source: claude, root: expand(root) })),
    ...[...codex.roots(), ...config.folders.codex].map((root) => ({ source: codex, root: expand(root) })),
  ];
  return all.filter((r, i) => all.findIndex((o) => o.root === r.root) === i);
}

async function list(root: string): Promise<string[]> {
  try {
    const entries = await readdir(root, { recursive: true, withFileTypes: true });
    return entries.filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
}

/** Whole lines from `from` on, with the position after each. An unfinished last line is left for next time. */
async function* lines(path: string, from: number): AsyncGenerator<{ line: string; end: number }> {
  let rest: Buffer[] = [];
  let end = from;
  for await (const chunk of createReadStream(path, { start: from, highWaterMark: 1 << 20 }) as AsyncIterable<Buffer>) {
    let start = 0;
    for (let at = chunk.indexOf(NEWLINE); at !== -1; at = chunk.indexOf(NEWLINE, start)) {
      const line = Buffer.concat([...rest, chunk.subarray(start, at)]);
      rest = [];
      start = at + 1;
      end += line.length + 1;
      yield { line: line.toString('utf8'), end };
    }
    if (start < chunk.length) rest.push(chunk.subarray(start));
  }
}
