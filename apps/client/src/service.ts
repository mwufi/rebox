/** Keeps the client running in the background: launchd on a Mac, systemd on Linux. */
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { command } from './command.js';
import { stateDir, writePrivate } from './files.js';

const LABEL = 'dev.rebox.client';
const UNIT = 'rebox-client.service';
/** Its own copy, so that switching branches or deleting the checkout does not stop it. */
const program = () => join(stateDir(), 'rebox-client.mjs');
export const logPath = () => join(stateDir(), 'client.log');
const plistPath = () => join(homedir(), 'Library/LaunchAgents', `${LABEL}.plist`);
const unitPath = () => join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'systemd/user', UNIT);

/** Settings that change where things are found. A key is never among them: it stays in the settings file. */
const KEEP = ['REBOX_CLIENT_HOME', 'XDG_CONFIG_HOME', 'XDG_STATE_HOME', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME'];
const environment = () => KEEP.flatMap((name) => (process.env[name] ? [[name, process.env[name]] as [string, string]] : []));

const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
export const plist = (node: string, script: string, log: string, env: [string, string][]) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array><string>${xml(node)}</string><string>${xml(script)}</string><string>run</string></array>
  <key>EnvironmentVariables</key>
  <dict>${env.map(([k, v]) => `<key>${k}</key><string>${xml(v)}</string>`).join('')}</dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>ProcessType</key><string>Background</string>
  <key>StandardOutPath</key><string>${xml(log)}</string>
  <key>StandardErrorPath</key><string>${xml(log)}</string>
</dict>
</plist>
`;

const quoted = (s: string) => `"${s.replace(/(["\\])/g, '\\$1').replace(/%/g, '%%').replace(/\$/g, '$$$$')}"`;
export const unit = (node: string, script: string, log: string, env: [string, string][]) => `[Unit]
Description=Rebox client

[Service]
ExecStart=${quoted(node)} ${quoted(script)} run
${env.map(([k, v]) => `Environment=${quoted(`${k}=${v}`)}\n`).join('')}Restart=always
RestartSec=30
StandardOutput=append:${log}
StandardError=append:${log}

[Install]
WantedBy=default.target
`;

const quiet = (command: string, args: string[]) => {
  try {
    execFileSync(command, args, { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};

export function startService(): void {
  const self = fileURLToPath(import.meta.url);
  if (!self.endsWith('.mjs')) throw new Error('build the client first: pnpm --filter @rebox/client build');
  mkdirSync(stateDir(), { recursive: true, mode: 0o700 });
  if (self !== program()) copyFileSync(self, program());
  if (process.platform === 'darwin') {
    writePrivate(plistPath(), plist(process.execPath, program(), logPath(), environment()));
    const domain = `gui/${userInfo().uid}`;
    quiet('launchctl', ['bootout', `${domain}/${LABEL}`]);
    // The old one may take a moment to leave.
    for (let i = 0; i < 10; i++) {
      if (quiet('launchctl', ['bootstrap', domain, plistPath()])) return;
      quiet('sleep', ['0.5']);
    }
    throw new Error(`launchctl did not accept ${plistPath()}`);
  }
  if (process.platform === 'linux') {
    writePrivate(unitPath(), unit(process.execPath, program(), logPath(), environment()));
    if (quiet('systemctl', ['--user', 'daemon-reload']) && quiet('systemctl', ['--user', 'enable', UNIT]) && quiet('systemctl', ['--user', 'restart', UNIT])) return;
    throw new Error(`systemd did not start it here. Keep this running some other way: ${command('run')}`);
  }
  throw new Error(`running in the background works on macOS and Linux. Elsewhere, keep this running: ${command('run')}`);
}

/** Returns whether there was one. */
export function stopService(): boolean {
  if (process.platform === 'darwin' && existsSync(plistPath())) {
    quiet('launchctl', ['bootout', `gui/${userInfo().uid}/${LABEL}`]);
    rmSync(plistPath());
    return true;
  }
  if (process.platform === 'linux' && existsSync(unitPath())) {
    quiet('systemctl', ['--user', 'disable', '--now', UNIT]);
    rmSync(unitPath());
    quiet('systemctl', ['--user', 'daemon-reload']);
    return true;
  }
  return false;
}

export const serviceInstalled = () => existsSync(process.platform === 'darwin' ? plistPath() : unitPath());
