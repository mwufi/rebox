import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';

const real = { DATABASE_URL: 'postgres://rebox_app:7c1e@db:5432/rebox', ADMIN_TOKEN: 'a'.repeat(32), INGEST_TOKEN: 'b'.repeat(32) };
const dev = { DATABASE_URL: 'postgres://rebox_app:rebox_app@db:5432/rebox', ADMIN_TOKEN: 'dev-admin-token', INGEST_TOKEN: 'dev-ingest-token' };

describe('loadConfig', () => {
  it('refuses to start a production server with a development secret, and names each one', () => {
    expect(() => loadConfig({ ...real, ADMIN_TOKEN: dev.ADMIN_TOKEN })).toThrow(/^ADMIN_TOKEN: still the development default/);
    expect(() => loadConfig({ ...real, INGEST_TOKEN: dev.INGEST_TOKEN })).toThrow(/^INGEST_TOKEN:/);
    expect(() => loadConfig({ ...real, DATABASE_URL: dev.DATABASE_URL })).toThrow(/^the password in DATABASE_URL:/);
    expect(() => loadConfig({ ...dev, REBOX_ENV: 'prod' })).toThrow(/^ADMIN_TOKEN, INGEST_TOKEN, the password in DATABASE_URL:/);
  });

  it('starts with real secrets, or with the defaults in development', () => {
    expect(loadConfig(real).env).toBe('prod');
    expect(loadConfig({ DATABASE_URL: real.DATABASE_URL }).adminToken).toBeNull();
    expect(loadConfig({ ...dev, REBOX_ENV: 'dev' }).env).toBe('dev');
  });
});
