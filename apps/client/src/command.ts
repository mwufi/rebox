import { homedir } from 'node:os';
import { basename } from 'node:path';

/**
 * How to run this client again, so that a command it prints works as printed: `rebox-client` when it
 * was started by that name, otherwise `node` and where its file is.
 */
export function command(args: string, script = process.argv[1] ?? 'rebox-client', home = homedir()): string {
  if (basename(script) === 'rebox-client') return `rebox-client ${args}`;
  // A shell expands ~ only outside quotes.
  const short = script.startsWith(`${home}/`) ? `~${script.slice(home.length)}` : script;
  const path = /^[\w~/.@%+:,-]+$/.test(short) ? short : `'${script.replaceAll("'", `'\\''`)}'`;
  return `node ${path} ${args}`;
}
