import { providersFromEnv, type ProviderConfig } from './signin/providers.js';

/** What the health check expects of this server (CONTRACTS §51). */
export interface WatchConfig {
  /** Null = nobody makes backups here, so a missing one is not a problem. */
  backupMaxAgeHours: number | null;
  /** Problems are posted here as {"text"}. */
  alertUrl: string | null;
  /** The bots this server runs. */
  sources: string[];
}

export interface Config {
  databaseUrl: string;
  port: number;
  ingestToken: string | null;
  adminToken: string | null;
  env: 'dev' | 'prod';
  name: string;
  description: string | null;
  access: 'public' | 'private';
  /** The addresses this server answers at; it proves its identity only for these (CONTRACTS §15). */
  origins: string[];
  /** The release this image was built from. */
  version?: string;
  /** Set at an address this server has left: where it lives now, shown on the card (CONTRACTS §15). */
  movedTo: string | null;
  providers: ProviderConfig[];
  /** Lets the first person in as the owner, while the graph has none (CONTRACTS §18). */
  setupToken: string | null;
  sessionDays: number;
  /** Ends a session nobody used for this long; unset, none ends before its day. */
  idleMinutes?: number;
  watch?: WatchConfig;
  /** Request limits (CONTRACTS §52). */
  limits?: boolean;
  /** Callers arrive through a proxy that sets X-Forwarded-For. */
  trustProxy?: boolean;
  /** How long the security log keeps an event (CONTRACTS §53). */
  logDays?: number;
}

function token(value: string | undefined): string | null {
  const v = value?.trim();
  return v ? v : null;
}

function access(value: string | undefined): 'public' | 'private' {
  const v = value?.trim() || 'public';
  if (v !== 'public' && v !== 'private') throw new Error(`invalid REBOX_ACCESS: ${value} (public or private)`);
  return v;
}

function origins(value: string | undefined, port: number): string[] {
  const list = (value ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  if (list.length === 0) return [`http://localhost:${port}`];
  return list.map((s) => {
    const origin = URL.canParse(s) ? new URL(s).origin : 'null';
    if (origin === 'null') throw new Error(`invalid REBOX_ORIGINS entry: ${s} (an address such as https://graph.example.org)`);
    return origin;
  });
}

/** Values from .env.example and docker-compose.yml: fine on a laptop, an open door anywhere else. */
const DEV_SECRETS = new Set(['dev-ingest-token', 'dev-admin-token', 'rebox_app', 'dev']);

function refuseDevSecrets(c: Config) {
  const bad = [
    ['ADMIN_TOKEN', c.adminToken],
    ['INGEST_TOKEN', c.ingestToken],
    ['the password in DATABASE_URL', URL.canParse(c.databaseUrl) ? decodeURIComponent(new URL(c.databaseUrl).password) : null],
  ].filter(([, v]) => v && DEV_SECRETS.has(v));
  if (bad.length > 0) {
    throw new Error(`${bad.map(([name]) => name).join(', ')}: still the development default. Set your own, or REBOX_ENV=dev on your own machine`);
  }
}

function movedTo(value: string | undefined): string | null {
  const v = value?.trim();
  if (!v) return null;
  const origin = URL.canParse(v) ? new URL(v).origin : 'null';
  if (origin === 'null') throw new Error(`invalid REBOX_MOVED_TO: ${v} (an address such as https://graph.example.org)`);
  return origin;
}

function setupToken(value: string | undefined): string | null {
  const v = token(value);
  if (v && v.length < 32) throw new Error('REBOX_SETUP_TOKEN must be at least 32 characters');
  return v;
}

function sessionDays(value: string | undefined): number {
  const days = Number(value?.trim() || 30);
  if (!Number.isInteger(days) || days < 1 || days > 365) throw new Error(`invalid REBOX_SESSION_DAYS: ${value} (1 to 365)`);
  return days;
}

function idleMinutes(value: string | undefined): number {
  const minutes = Number(value?.trim() || 0);
  if (!Number.isInteger(minutes) || (minutes !== 0 && minutes < 5) || minutes > 43200) throw new Error(`invalid REBOX_IDLE_MINUTES: ${value} (5 to 43200, or 0 for never)`);
  return minutes;
}

function logDays(value: string | undefined): number {
  const days = Number(value?.trim() || 400);
  if (!Number.isInteger(days) || days < 90 || days > 3650) throw new Error(`invalid REBOX_LOG_DAYS: ${value} (90 to 3650)`);
  return days;
}

function watch(env: NodeJS.ProcessEnv): WatchConfig {
  const hours = Number(env.REBOX_BACKUP_MAX_AGE_HOURS?.trim() || 0);
  if (!Number.isFinite(hours) || hours < 0) throw new Error(`invalid REBOX_BACKUP_MAX_AGE_HOURS: ${env.REBOX_BACKUP_MAX_AGE_HOURS}`);
  const alertUrl = env.REBOX_ALERT_URL?.trim() || null;
  // The address is a secret, so the message does not repeat it.
  if (alertUrl && !/^https?:\/\//.test(alertUrl)) throw new Error('invalid REBOX_ALERT_URL: it must start with https://');
  return {
    backupMaxAgeHours: hours || null,
    alertUrl,
    sources: (env.REBOX_SOURCES ?? '').split(',').map((s) => s.trim()).filter(Boolean),
  };
}

/** Reads CONTRACTS §9 env vars. Unset tokens disable that principal; REBOX_ENV defaults to prod. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const databaseUrl = env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is required');
  const port = Number(env.PORT ?? 3000);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error(`invalid PORT: ${env.PORT}`);
  const config: Config = {
    databaseUrl,
    port,
    ingestToken: token(env.INGEST_TOKEN),
    adminToken: token(env.ADMIN_TOKEN),
    env: env.REBOX_ENV === 'dev' ? 'dev' : 'prod',
    name: env.REBOX_NAME?.trim() || 'Rebox',
    description: env.REBOX_DESCRIPTION?.trim() || null,
    access: access(env.REBOX_ACCESS),
    origins: origins(env.REBOX_ORIGINS, port),
    version: env.REBOX_VERSION?.trim() || 'dev',
    movedTo: movedTo(env.REBOX_MOVED_TO),
    providers: providersFromEnv(env),
    setupToken: setupToken(env.REBOX_SETUP_TOKEN),
    sessionDays: sessionDays(env.REBOX_SESSION_DAYS),
    idleMinutes: idleMinutes(env.REBOX_IDLE_MINUTES),
    watch: watch(env),
    trustProxy: env.REBOX_TRUST_PROXY === 'true',
    logDays: logDays(env.REBOX_LOG_DAYS),
    limits: env.REBOX_ENV !== 'dev' && env.REBOX_RATE_LIMITS !== 'off',
  };
  if (config.env === 'prod') refuseDevSecrets(config);
  return config;
}
