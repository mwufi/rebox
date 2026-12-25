// `./rebox audit`: compares a server with the settings a SOC 2 audit asks for (docs/SOC2.md).
// Runs inside the API's container, so it sees what the server really uses. The host's own facts
// come in as FACTS. Prints a dated report and exits 1 when something is to be fixed.
const env = process.env;
const host = JSON.parse(env.FACTS);
const now = Date.now();
const DAY = 86_400_000;
const daysSince = (iso) => (iso ? Math.floor((now - Date.parse(iso)) / DAY) : Infinity);

async function get(path) {
  const res = await fetch(`http://127.0.0.1:3000${path}`, { headers: { authorization: `Bearer ${env.ADMIN_TOKEN}` } });
  if (!res.ok) throw new Error(`${path} answered ${res.status}`);
  return res.json();
}
const [card, settings, people, health, reviews] = await Promise.all([
  get('/v0/server'),
  get('/v0/settings'),
  get('/v0/admin/users'),
  get('/v0/admin/health'),
  get('/v0/admin/log?action=people.exported&limit=1'),
]);

const active = people.filter((p) => p.status === 'active');
const owners = active.filter((p) => p.role === 'owner');
const names = (list) => list.map((p) => p.id).join(', ');
const providers = (card.sign_in ?? []).map((p) => p.name);
// An account with a token and no browser is a script, which cannot sign in with a provider.
const noProvider = active.filter((p) => p.sign_ins.length === 0 && (p.sessions > 0 || !p.has_token));
const tokens = active.filter((p) => p.has_token);
const absent = active.filter((p) => daysSince(p.last_seen_at ?? p.created_at) >= 90);
const oldTokens = active.filter((p) => p.has_token && daysSince(p.token_used_at ?? p.created_at) >= 90);
const sessionDays = Number(env.REBOX_SESSION_DAYS || 30);
const idle = Number(env.REBOX_IDLE_MINUTES || 0);
const logDays = Number(env.REBOX_LOG_DAYS || 400);
const reviewed = reviews.events[0]?.at;
const backupHours = health.last_backup ? (now - Date.parse(health.last_backup.at)) / 3_600_000 : Infinity;

/** [area, criterion, passes (null: cannot tell), what is so when it does, what to do when it does not] */
const checks = [
  ['Who can get in', 'CC6.1', card.access === 'private', 'Only signed-in people can read', 'Anybody can read this graph: close it in Settings, Graph'],
  ['Who can get in', 'CC6.2', settings.joining !== 'anyone', 'Nobody joins without an invite or your email domain', 'Anybody who signs in becomes a member: change it in Settings, People'],
  ['Who can get in', 'CC6.1', providers.length > 0, `People sign in with ${providers.join(', ')}`, 'Connect your sign-in provider, and require two steps there (docs/SIGN_IN.md)'],
  ['Who can get in', 'CC6.1', providers.length > 0 && noProvider.length === 0, 'Every account uses a provider', `These accounts use links or tokens and not a provider: ${names(noProvider) || 'none yet'}`],
  ['Who can get in', 'CC6.1', sessionDays <= 1, 'A sign-in lasts a day at most', `A sign-in lasts ${sessionDays} days: ./rebox set REBOX_SESSION_DAYS=1`],
  ['Who can get in', 'CC6.1', idle > 0, `An unused session ends after ${idle} minutes`, 'Unused sessions stay open: ./rebox set REBOX_IDLE_MINUTES=60'],
  ['Who can get in', 'CC6.2', absent.length === 0, 'Every account was used in the last 90 days', `Not used for 90 days, so remove their access: ${names(absent)}`],
  ['Who can get in', 'CC6.1', oldTokens.length === 0, tokens.length ? `API tokens in use: ${names(tokens)}` : 'There are no API tokens', `API tokens not used for 90 days, so end them: ${names(oldTokens)}`],
  ['Who can get in', 'CC6.3', daysSince(reviewed) <= 100, `The list of people was last taken out for review on ${reviewed?.slice(0, 10)}`, 'Nobody took out the list of people in the last 100 days: ./rebox people, and go through it'],
  ['Who can get in', 'CC6.3', owners.length >= 2 && owners.length <= 4, `Owners: ${names(owners)}`, `Two to four people should be owners. Now: ${names(owners) || 'nobody'}`],
  ['The way in', 'CC6.7', host.url.startsWith('https://') || env.REBOX_TRUST_PROXY === 'true', 'The address uses HTTPS', 'There is no HTTPS: ./rebox up --domain <address>'],
  ['The way in', 'CC6.6', env.REBOX_RATE_LIMITS !== 'off', 'Repeated tries are slowed down', 'Request limits are off: ./rebox set REBOX_RATE_LIMITS=on'],
  ['The way in', 'CC6.1', host.private, 'Only their owner can read rebox.env and the backups on this machine', 'Others on this machine can read the secrets: chmod 600 rebox.env && chmod 700 backups'],
  ['Watching', 'CC7.2', health.alerts, 'Problems are sent to somebody', 'Problems are sent to nobody: ./rebox alerts <address>'],
  ['Watching', 'CC7.2', logDays >= 365, `The security log is kept for ${logDays} days`, `The security log is kept for ${logDays} days: ./rebox set REBOX_LOG_DAYS=400`],
  ['Watching', 'CC7.3', health.ok, 'No problem is open', `Open problems: ${health.problems.map((p) => p.message).join('; ')}`],
  ['Watching', 'CC7.1', host.newest ? host.newest === host.version : null, 'This is the newest release', !host.newest ? 'GitHub did not say what the newest release is' : `${host.newest} is out and this is ${host.version}: ./rebox upgrade`],
  ['Backups', 'A1.2', backupHours <= 26, `The last backup is from ${health.last_backup?.at.slice(0, 16).replace('T', ' ')} UTC`, 'There is no backup from the last day: ./rebox logs backup'],
  ['Backups', 'C1.1', host.encrypted, 'The last backup is encrypted', 'The last backup is not encrypted: ./rebox backup-key, then ./rebox backup'],
];

const lines = [
  `Audit of ${card.name}, ${host.url}`,
  `${new Date(now).toISOString().slice(0, 16).replace('T', ' ')} UTC, Rebox ${host.version}, run by ${host.by}`,
];
let area = '';
for (const [part, criterion, passes, yes, no] of checks) {
  if (part !== area) lines.push('', part);
  area = part;
  lines.push(`  ${passes ? 'ok ' : passes === null ? '-  ' : 'FIX'}  ${criterion.padEnd(5)}  ${passes ? yes : no}`);
}
lines.push(
  '',
  'This cannot be seen from here, so keep your own proof (docs/SOC2.md)',
  '  -    CC6.1  The disk of this machine is encrypted',
  '  -    CC6.1  Who can log in to this machine, and that they need two steps',
  '  -    CC7.2  The logs are copied to a place nobody on this machine can change',
  '  -    A1.2   Backups are copied to another place every night',
  '  -    A1.3   Somebody restored a backup on a spare machine in the last year',
);
const open = checks.filter((c) => c[2] === false).length;
lines.push('', open ? `${open} of ${checks.length} to fix` : 'Nothing to fix');
console.log(lines.join('\n').replace(/[^\P{C}\n]/gu, ''));
process.exitCode = open ? 1 : 0;
