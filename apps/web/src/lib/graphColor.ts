/** The colour a graph is painted with: picked from its address, so it is the same wherever it is opened. */
import { HOME, type ServerEntry } from './servers';

export const PALETTE = ['#0c4a57', '#2338a8', '#7b1e2e', '#17503a', '#4f2160', '#9c3d14', '#8a1f5c', '#6b4b0a'] as const;

const hash = (s: string) => [...s].reduce((h, c) => (h * 33 + c.charCodeAt(0)) >>> 0, 5381);

/** One colour per server; two servers in the same list never share one while the palette lasts. */
export function graphColors(servers: readonly Pick<ServerEntry, 'key'>[], homeHost: string): Map<string, string> {
  const colors = new Map<string, string>();
  const used = new Set<number>();
  for (const { key } of servers) {
    let i = hash(key === HOME ? homeHost : key) % PALETTE.length;
    for (let n = 0; used.has(i) && n < PALETTE.length; n++) i = (i + 1) % PALETTE.length;
    used.add(i);
    colors.set(key, PALETTE[i]!);
  }
  return colors;
}
