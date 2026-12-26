/** Where the client keeps its settings and what it remembers. Everything is readable by its person only. */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

const base = (xdg: string | undefined, fallback: string) =>
  process.env.REBOX_CLIENT_HOME ?? join(xdg || join(homedir(), fallback), 'rebox-client');

export const configDir = () => base(process.env.XDG_CONFIG_HOME, '.config');
export const stateDir = () => base(process.env.XDG_STATE_HOME, '.local/state');

export function readJson<T>(path: string): T | null {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T;
  } catch {
    throw new Error(`${path} is not valid JSON`);
  }
}

/** Written beside the old file and then swapped in, so a crash never leaves half a file. */
export function writePrivate(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const next = `${path}.${process.pid}.tmp`;
  writeFileSync(next, content, { mode: 0o600 });
  chmodSync(next, 0o600);
  renameSync(next, path);
}

/** One client at a time, or two would undo each other's bookkeeping. Returns what gives the lock back. */
export function lock(): () => void {
  const path = join(stateDir(), 'lock');
  mkdirSync(stateDir(), { recursive: true, mode: 0o700 });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      writeFileSync(path, String(process.pid), { flag: 'wx', mode: 0o600 });
      return () => rmSync(path, { force: true });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      const pid = holder();
      if (pid) throw new Error(`the client is already running (process ${pid}); it picks up changes by itself`);
      rmSync(path, { force: true });
    }
  }
  throw new Error(`could not take ${path}`);
}

/** The process that has the lock, if it is still alive. */
export function holder(): number | null {
  try {
    const pid = Number(readFileSync(join(stateDir(), 'lock'), 'utf8'));
    if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return null;
    process.kill(pid, 0);
    return pid;
  } catch (err) {
    // EPERM: it is alive and belongs to somebody else.
    return (err as NodeJS.ErrnoException).code === 'EPERM' ? -1 : null;
  }
}
