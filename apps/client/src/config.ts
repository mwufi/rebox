/** The person's settings: which server, and who sees which project. */
import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { configDir, readJson, writePrivate } from './files.js';

export type Audience = 'me' | 'team' | 'off';
export const AUDIENCES: readonly Audience[] = ['off', 'me', 'team'];

export interface Config {
  server?: string;
  key?: string;
  /** Allows http:// to a machine other than this one. */
  insecure?: boolean;
  /** Tells folders on this machine from folders of the same name on another. */
  machine: string;
  /** Who sees sessions: a rule for a repo (`github.com/owner/name`) or a folder, else the default. */
  share: { default: Audience; rules: Record<string, Audience> };
  /** `names` sends only names given to sessions. `prompts` falls back to the start of the first prompt. */
  titles: 'names' | 'prompts';
  /** More folders with logs, for people with several accounts. */
  folders: { claude: string[]; codex: string[] };
}

export const configPath = () => join(configDir(), 'config.json');

export function loadConfig(): Config {
  const saved = readJson<Partial<Config>>(configPath()) ?? {};
  const config: Config = {
    ...saved,
    machine: saved.machine ?? randomBytes(8).toString('hex'),
    share: { default: saved.share?.default ?? 'me', rules: saved.share?.rules ?? {} },
    titles: saved.titles ?? 'names',
    folders: { claude: saved.folders?.claude ?? [], codex: saved.folders?.codex ?? [] },
  };
  // A typo must not end up sharing something.
  for (const [what, who] of [['default', config.share.default], ...Object.entries(config.share.rules)] as [string, Audience][]) {
    if (!AUDIENCES.includes(who)) throw new Error(`${configPath()}: share for ${what} must be off, me or team`);
  }
  if (!['names', 'prompts'].includes(config.titles)) throw new Error(`${configPath()}: titles must be names or prompts`);
  if (!saved.machine) saveConfig(config);
  return config;
}

export const saveConfig = (config: Config) => writePrivate(configPath(), `${JSON.stringify(config, null, 2)}\n`);

export const expand = (path: string) => resolve(path.replace(/^~(?=$|\/)/, homedir()));
export const inside = (path: string, folder: string) => path === folder || path.startsWith(folder.endsWith(sep) ? folder : folder + sep);

/**
 * Who sees a project. A rule for exactly this repo or folder comes first, then the closest folder
 * around it, then the default. A repo checked out in several places gets the narrowest answer.
 */
export function audienceOf(config: Config, repoKey: string | null, roots: Iterable<string>): Audience {
  const rules = Object.entries(config.share.rules);
  const exact = repoKey && config.share.rules[repoKey];
  if (exact) return exact;
  const answers = [...roots].map((root) => {
    const [closest] = rules
      .filter(([where]) => /^[~/]/.test(where) && inside(root, expand(where)))
      .sort((a, b) => expand(b[0]).length - expand(a[0]).length);
    return closest?.[1] ?? config.share.default;
  });
  return answers.sort((a, b) => AUDIENCES.indexOf(a) - AUDIENCES.indexOf(b))[0] ?? config.share.default;
}
