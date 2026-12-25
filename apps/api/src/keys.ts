/**
 * Identity values that do not identify anybody (CONTRACTS §4, "Values that do not count"): the
 * twin of apps/worker/rebox_worker/keys.py, which says why. Shared cases: contracts/shared-keys.json.
 */

/** A value that more entities than this carry is somebody's mistake or a shared page. */
export const MAX_HOLDERS = 5;

const words = (s: string) => new Set(s.trim().split(/\s+/));

/** Hosts where everybody has a page. */
const SHARED_HOSTS = words(`
  about.me angel.co apps.apple.com bento.me beacons.ai behance.net bio.link bit.ly
  bsky.app cal.com calendly.com campsite.bio carrd.co crunchbase.com discord.com discord.gg
  docs.google.com dribbble.com drive.google.com etsy.com f6s.com facebook.com fb.com
  forms.gle framer.website github.com github.io gitlab.com gofundme.com goodreads.com
  google.com gumroad.com herokuapp.com hey.xyz huggingface.co imdb.com instagram.com
  itch.io kickstarter.com linkedin.com linkin.bio linktr.ee lu.ma luma.com mastodon.social
  medium.com meetup.com msha.ke netlify.app news.ycombinator.com notion.site notion.so
  open.spotify.com pages.dev patreon.com pinterest.com play.google.com producthunt.com
  reddit.com sites.google.com solo.to soundcloud.com spotify.com stackoverflow.com
  substack.com t.co t.me taplink.cc telegram.me threads.net tiktok.com tinyurl.com
  tumblr.com twitch.tv twitter.com vercel.app vimeo.com warpcast.com wellfound.com
  whatsapp.com wikipedia.org wixsite.com wordpress.com x.com ycombinator.com youtu.be
  youtube.com
`);

/** Mailboxes a team shares. */
const ROLE_MAILBOXES = words(`
  accounts admin billing bookings careers contact enquiries events feedback finance
  founders hello help hey hi hiring hr info inquiries investors invoices ir jobs legal mail
  marketing media news newsletter no-reply noreply office operations ops partnerships people
  press privacy recruiting sales security service support talent team webmaster welcome
`);

/** github.com for "GitHub, Inc.", x.com for "X Corp" but not for "Exa". */
function isNamed(host: string, name: string): boolean {
  const label = host.slice(0, host.lastIndexOf('.')).replace(/[^\p{L}\p{N}]+/gu, '');
  const parts = name.toLowerCase().split(/[^\p{L}\p{N}]+/u);
  return parts.includes(label) || (label.length >= 4 && parts.join('').includes(label));
}

/** True when a normalized value says nothing about which `kind` called `name` this is. */
export function isShared(kind: string, predicate: string, value: string, name: string | null): boolean {
  if (predicate === 'email') return ROLE_MAILBOXES.has(value.split('@')[0]!.split('+')[0]!);
  if (predicate !== 'domain' && predicate !== 'website' && predicate !== 'url') return false;
  if (kind === 'person') return true;
  const m = /^(?:[^:/]+:\/\/)?([^/:]+)(?::\d+)?(\/.*)?$/.exec(value);
  if (!m || m[2] || !SHARED_HOSTS.has(m[1]!)) return false;
  return name !== null && name !== '' && !isNamed(m[1]!, name);
}
