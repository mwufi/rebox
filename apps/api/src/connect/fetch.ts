/** Reads an address that a person typed in, without letting them reach anything on the server's own network. */
import { lookup } from 'node:dns';
import { get as getHttp } from 'node:http';
import { get as getHttps } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';

/** Why a link cannot be read, in words for the person who gave it. Never repeats the link. */
export class LinkError extends Error {}

/** How much is read, how often it may point elsewhere, and how long it may take. */
export interface Limits {
  bytes: number;
  redirects: number;
  ms: number;
}
const CALENDAR: Limits = { bytes: 20 * 1024 * 1024, redirects: 3, ms: 60_000 };

const closed = new BlockList();
for (const range of [
  '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16', '172.16.0.0/12', '192.0.0.0/24',
  '192.168.0.0/16', '198.18.0.0/15', '224.0.0.0/3',
]) {
  const [net, bits] = range.split('/') as [string, string];
  closed.addSubnet(net, Number(bits));
}
const openV6 = new BlockList();
openV6.addSubnet('2000::', 3, 'ipv6');
const tunnels = new BlockList();
for (const [net, bits] of [['2001::', 32], ['2001:db8::', 32], ['2002::', 16]] as const) tunnels.addSubnet(net, bits, 'ipv6');

export const isPublicAddress = (address: string): boolean =>
  isIP(address) === 4 ? !closed.check(address) : isIP(address) === 6 && openV6.check(address, 'ipv6') && !tunnels.check(address, 'ipv6');

/** Checks the addresses that are then connected to, so a name cannot change its answer in between. */
export const publicLookup: LookupFunction = (host, options, done) =>
  lookup(host, { ...options, all: true }, (err, found) => {
    if (err) return done(new LinkError('Nothing answers at this link.'), '');
    if (!found.length || !found.every((a) => isPublicAddress(a.address))) return done(new LinkError('This link leads to a private network.'), '');
    if (options.all) return done(null, found);
    done(null, found[0]!.address, found[0]!.family);
  });

export function checkLink(link: string, local = false): URL {
  const typed = link.trim().replace(/^webcals?:\/\//i, 'https://');
  if (!URL.canParse(typed)) throw new LinkError('This is not a link.');
  const url = new URL(typed);
  if (local) return url;
  if (url.protocol !== 'https:') throw new LinkError('The link must start with https://.');
  if (url.port || isIP(url.hostname.replace(/^\[|\]$/g, ''))) throw new LinkError('This link leads to a private network.');
  return url;
}

/** `local` lets a server in development read http and its own machine. */
export async function readLink(link: string, local = false, limits = CALENDAR): Promise<string> {
  const signal = AbortSignal.timeout(limits.ms);
  let url = checkLink(link, local);
  for (let hop = 0; hop <= limits.redirects; hop++) {
    const answer = await request(url, local, signal, limits.bytes);
    if (typeof answer === 'string') return answer;
    url = checkLink(answer.href, local);
  }
  throw new LinkError('This link keeps sending us elsewhere.');
}

/** The body, or where it says to go instead. */
function request(url: URL, local: boolean, signal: AbortSignal, maxBytes: number): Promise<string | URL> {
  return new Promise((resolve, reject) => {
    const get = url.protocol === 'http:' ? getHttp : getHttps;
    const req = get(url, { signal, headers: { 'user-agent': 'Rebox', 'accept-encoding': 'identity' }, ...(local ? {} : { lookup: publicLookup }) }, (res) => {
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400 && res.headers.location && URL.canParse(res.headers.location, url.href)) {
        res.destroy();
        return resolve(new URL(res.headers.location, url));
      }
      if (status !== 200) {
        res.destroy();
        const gone = [401, 403, 404, 410].includes(status);
        return reject(new LinkError(gone ? 'This link does not open a calendar. It may have been reset.' : `The calendar answered with an error (${status}).`));
      }
      const parts: Buffer[] = [];
      let size = 0;
      res.on('data', (part: Buffer) => {
        size += part.length;
        if (size > maxBytes) res.destroy(new LinkError('This calendar is too large to read.'));
        else parts.push(part);
      });
      res.on('end', () => resolve(Buffer.concat(parts).toString('utf8')));
      res.on('error', (err) => reject(toLinkError(err)));
    });
    req.on('error', (err) => reject(toLinkError(err)));
  });
}

const toLinkError = (err: Error) => (err instanceof LinkError ? err : new LinkError(err.name === 'AbortError' || err.name === 'TimeoutError' ? 'The calendar took too long to answer.' : 'Nothing answers at this link.'));
