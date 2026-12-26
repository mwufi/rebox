/** Finds the project a folder belongs to: its git repository, or else the folder itself. Runs no commands. */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { inside } from './config.js';

export interface Repo {
  /** `github.com/owner/name`, the same on every machine. */
  key: string;
  name: string;
  url: string;
}
export interface Place {
  /** The top folder of this checkout, which file names are relative to. */
  root: string;
  /** The project's main folder: for a git worktree, the checkout it was made from. */
  home: string;
  repo: Repo | null;
}

/** Reads any way of writing a remote. Null for one that is a folder, or that no one else could open. */
export function parseRemote(remote: string): Repo | null {
  const s = remote.trim();
  const m = /^(?:https?|ssh|git):\/\/(?:[^@/]*@)?([^/:]+)(?::\d+)?\/(.+)$/i.exec(s) ?? /^(?:[^@/\s]+@)?([^/:\s]{2,}):(?!\/\/)(.+)$/.exec(s);
  if (!m) return null;
  let host = m[1]!.toLowerCase();
  // `github-work` is a name from ~/.ssh/config for a second account.
  if (!host.includes('.')) {
    if (!host.startsWith('github')) return null;
    host = 'github.com';
  }
  const path = m[2]!.replace(/[?#].*$/, '').replace(/^\/+|\/+$/g, '').replace(/\.git$/i, '');
  if (!path || !/^[\w.~/-]+$/.test(path)) return null;
  return { key: `${host}/${path}`.toLowerCase(), name: path, url: `https://${host}/${path}` };
}

function remoteOf(gitDir: string): Repo | null {
  let config: string;
  try {
    config = readFileSync(join(gitDir, 'config'), 'utf8');
  } catch {
    return null;
  }
  const remotes = new Map<string, string>();
  let section: string | null = null;
  for (const line of config.split('\n')) {
    const head = /^\s*\[(.+?)\]/.exec(line);
    if (head) section = /^remote "(.+)"$/.exec(head[1]!)?.[1] ?? null;
    const url = section && /^\s*url\s*=\s*(.+?)\s*$/.exec(line);
    if (url && !remotes.has(section!)) remotes.set(section!, url[1]!);
  }
  const url = remotes.get('origin') ?? [...remotes.values()][0];
  return url ? parseRemote(url) : null;
}

function readGit(root: string): Place | null {
  const dot = join(root, '.git');
  if (!existsSync(dot)) return null;
  if (statSync(dot).isDirectory()) return { root, home: root, repo: remoteOf(dot) };
  // A worktree or submodule: a file that says where its git folder is.
  const at = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(dot, 'utf8'))?.[1];
  if (!at) return null;
  const gitDir = resolve(root, at);
  const worktree = /^(.*)[/\\]worktrees[/\\][^/\\]+$/.exec(gitDir);
  if (!worktree) return { root, home: root, repo: remoteOf(gitDir) };
  const common = worktree[1]!;
  return { root, home: basename(common) === '.git' ? dirname(common) : common, repo: remoteOf(common) };
}

const temporary = [tmpdir(), '/tmp', '/private/tmp', '/var/folders', '/private/var/folders'];
/** The home folder and temporary folders are where things happen to be, not projects. */
const nowhere = (dir: string) => dir === '/' || dir === homedir() || temporary.some((t) => inside(dir, t));

const CACHE_MS = 10 * 60_000;

export class Places {
  /** Set when `known` has something new to keep. */
  learned = false;
  private cache = new Map<string, { at: number; place: Place | null }>();
  /** `known` is what was found before, for checkouts that have been deleted since. It is kept between runs. */
  constructor(private readonly known: Record<string, Place> = {}) {}

  /** The repository around a folder, or null. */
  repository(dir: string): Place | null {
    const hit = this.cache.get(dir);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.place;
    let place = this.search(dir);
    if (place) {
      if (JSON.stringify(this.known[place.root]) !== JSON.stringify(place)) this.learned = true;
      this.known[place.root] = place;
    } else if (!existsSync(dir)) place = this.remembered(dir);
    this.cache.set(dir, { at: Date.now(), place });
    return place;
  }

  /** Where a session ran. A folder without git is a project of its own. */
  project(cwd: string, remote?: string): Place | null {
    const found = this.repository(cwd);
    if (found) return found;
    const repo = remote && !existsSync(cwd) ? parseRemote(remote) : null;
    if (repo) return { root: cwd, home: cwd, repo };
    if (nowhere(cwd)) return null;
    // Deleted worktrees of tools that keep them under <repo name>/<worktree name>.
    const kept = /^(.*[/\\](?:conductor[/\\]workspaces|\.claude-worktrees)[/\\][^/\\]+)[/\\]([^/\\]+)/.exec(cwd);
    if (kept) return { root: kept[0], home: kept[1]!, repo: null };
    return { root: cwd, home: cwd, repo: null };
  }

  /** Every checkout of a repository seen on this machine. */
  checkouts(repoKey: string): string[] {
    return Object.values(this.known).flatMap((p) => (p.repo?.key === repoKey ? [p.home, p.root] : []));
  }

  private search(dir: string): Place | null {
    // A deleted worktree inside its own repository: file names start below the worktree.
    const worktree = /^(.*?)[/\\]\.claude[/\\]worktrees[/\\][^/\\]+/.exec(dir);
    for (let at = dir; ; at = dirname(at)) {
      let place: Place | null = null;
      try {
        place = readGit(at);
      } catch {
        // Not ours to read.
      }
      if (place) {
        if (place.root === homedir()) return null;
        return worktree && place.root === worktree[1] ? { ...place, root: worktree[0] } : place;
      }
      if (at === dirname(at)) return null;
    }
  }

  private remembered(dir: string): Place | null {
    for (let at = dir; at !== dirname(at); at = dirname(at)) if (this.known[at]) return this.known[at]!;
    return null;
  }
}
