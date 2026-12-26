/** Strict ISO 8601 date / timestamp check (rejects 2021-02-30, 2021-13-01, 25:00, ...). */
const ISO_RE =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(Z|[+-]\d{2}(?::?\d{2})?)?)?$/;

export function isIsoDate(s: string): boolean {
  const m = ISO_RE.exec(s);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const day = new Date(Date.UTC(y, mo - 1, d));
  if (day.getUTCFullYear() !== y || day.getUTCMonth() !== mo - 1 || day.getUTCDate() !== d) return false;
  if (m[4] !== undefined && (Number(m[4]) > 23 || Number(m[5]) > 59 || Number(m[6] ?? 0) > 59)) return false;
  const offset = m[7];
  if (offset && offset !== 'Z' && (Number(offset.slice(1, 3)) > 15 || (offset.length > 3 && Number(offset.slice(-2)) > 59))) return false;
  return Number.isFinite(isoToMs(s));
}

/** Milliseconds since epoch; date-only strings are UTC midnight (the DB session runs in UTC). */
export function isoToMs(s: string): number {
  if (s.length === 10) return Date.parse(`${s}T00:00:00Z`);
  const date = s.replace(' ', 'T');
  // PostgreSQL accepts a numeric offset with only hours. JS needs minutes and
  // otherwise interprets timestamps without a zone in the host's local zone.
  const offset = /[+-]\d{2}(?::?\d{2})?$/.exec(date);
  if (offset) return Date.parse(offset[0].length === 3 ? date + ':00' : date);
  return Date.parse(date.endsWith('Z') ? date : date + 'Z');
}

export function isTimeZone(tz: string): boolean {
  try {
    return tz.length <= 64 && Boolean(new Intl.DateTimeFormat('en', { timeZone: tz }));
  } catch {
    return false;
  }
}
