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

/** Reads CONTRACTS §9 env vars. Unset tokens disable that principal; REBOX_ENV defaults to prod. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const databaseUrl = env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is required');
  const port = Number(env.PORT ?? 3000);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error(`invalid PORT: ${env.PORT}`);
  return {
    databaseUrl,
    port,
    ingestToken: token(env.INGEST_TOKEN),
    adminToken: token(env.ADMIN_TOKEN),
    env: env.REBOX_ENV === 'dev' ? 'dev' : 'prod',
    name: env.REBOX_NAME?.trim() || 'Rebox',
    description: env.REBOX_DESCRIPTION?.trim() || null,
    access: access(env.REBOX_ACCESS),
    origins: origins(env.REBOX_ORIGINS, port),
  };
}
