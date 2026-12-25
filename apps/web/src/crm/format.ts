const DAY = 86_400_000;

/** Today where the person is, as YYYY-MM-DD. */
export function today(offset = 0): string {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const utc = (day: string) => Date.parse(`${day}T00:00:00Z`);
const daysFromToday = (day: string) => Math.round((utc(day) - utc(today())) / DAY);

/** "Today", "Tomorrow", "Fri", "Jan 9", "Jan 9, 2025". */
export function dayText(day: string): string {
  const n = daysFromToday(day);
  if (n === 0) return 'Today';
  if (n === 1) return 'Tomorrow';
  if (n === -1) return 'Yesterday';
  const format = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-US', { ...o, timeZone: 'UTC' }).format(utc(day));
  if (n > 1 && n < 7) return format({ weekday: 'short' });
  return format({ month: 'short', day: 'numeric', ...(day.slice(0, 4) === today().slice(0, 4) ? {} : { year: 'numeric' }) });
}

export const isOverdue = (day: string | null) => day !== null && daysFromToday(day) < 0;

/** The local day a moment fell on. */
export function dayOf(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** "3d", "5w", "8mo": how long since; nothing on the first day. */
export function ageText(iso: string, now = Date.now()): string {
  const days = Math.max(0, Math.floor((now - Date.parse(iso)) / DAY));
  if (days === 0) return '';
  if (days < 14) return `${days}d`;
  if (days < 60) return `${Math.floor(days / 7)}w`;
  if (days < 730) return `${Math.floor(days / 30)}mo`;
  return `${Math.floor(days / 365)}y`;
}

export const CURRENCIES = ['USD', 'EUR', 'GBP', 'CAD', 'AUD', 'CHF', 'INR', 'JPY', 'SGD', 'BRL', 'ILS', 'SEK'];

export function moneyText(n: number, currency: string, compact = false): string {
  const small = !compact || Math.abs(n) < 10_000;
  const cents = Number.isInteger(n) ? 0 : 2;
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency,
    currencyDisplay: 'narrowSymbol',
    ...(small ? { minimumFractionDigits: cents, maximumFractionDigits: cents } : { notation: 'compact', minimumFractionDigits: 0, maximumFractionDigits: 1 }),
  }).format(n);
}

const UNIT: Record<string, number> = { k: 1e3, m: 1e6, mm: 1e6, b: 1e9, bn: 1e9 };

/** "$1.2M", "250k", "1,500", "12%" as a number; null when it is not one. */
export function parseAmount(text: string): number | null {
  const m = /^[^\d.-]*(-?[\d,]*\.?\d+)\s*(k|mm?|bn?|%)?(?:\s*[a-z]{3})?$/i.exec(text.trim());
  if (!m) return null;
  const n = Number(m[1]!.replace(/,/g, '')) * (UNIT[m[2]?.toLowerCase() ?? ''] ?? 1);
  return Number.isFinite(n) ? Number(n.toPrecision(15)) : null;
}
