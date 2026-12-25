"""Identity values that do not identify anybody (CONTRACTS §4, "Values that do not count").

A domain, a website or a mailbox is only a key when one thing owns it. ``linktr.ee`` on a
startup's profile, ``info@acme.com`` on three contacts or a value that many entities already carry
says nothing about who somebody is, and matching on it once joins strangers for good. The claims
themselves are still written; they are just not used to match or to mint an id.

``apps/api/src/keys.ts`` is the same list for what people type; ``contracts/shared-keys.json``
holds the cases both must agree on.
"""

from __future__ import annotations

import re

# A value that more entities than this carry is somebody's mistake or a shared page.
MAX_HOLDERS = 5

# Hosts where everybody has a page.
SHARED_HOSTS = frozenset(
    {
        "about.me", "angel.co", "apps.apple.com", "bento.me", "beacons.ai", "behance.net", "bio.link",
        "bit.ly", "bsky.app", "cal.com", "calendly.com", "campsite.bio", "carrd.co", "crunchbase.com",
        "discord.com", "discord.gg", "docs.google.com", "dribbble.com", "drive.google.com", "etsy.com",
        "f6s.com", "facebook.com", "fb.com", "forms.gle", "framer.website", "github.com", "github.io",
        "gitlab.com", "gofundme.com", "goodreads.com", "google.com", "gumroad.com", "herokuapp.com",
        "hey.xyz", "huggingface.co", "imdb.com", "instagram.com", "itch.io", "kickstarter.com",
        "linkedin.com", "linkin.bio", "linktr.ee", "lu.ma", "luma.com", "mastodon.social", "medium.com",
        "meetup.com", "msha.ke", "netlify.app", "news.ycombinator.com", "notion.site", "notion.so",
        "open.spotify.com", "pages.dev", "patreon.com", "pinterest.com", "play.google.com",
        "producthunt.com", "reddit.com", "sites.google.com", "solo.to", "soundcloud.com", "spotify.com",
        "stackoverflow.com", "substack.com", "t.co", "t.me", "taplink.cc", "telegram.me", "threads.net",
        "tiktok.com", "tinyurl.com", "tumblr.com", "twitch.tv", "twitter.com", "vercel.app",
        "vimeo.com", "warpcast.com", "wellfound.com", "whatsapp.com", "wikipedia.org", "wixsite.com",
        "wordpress.com", "x.com", "ycombinator.com", "youtu.be", "youtube.com",
    }
)  # fmt: skip

# Mailboxes a team shares.
ROLE_MAILBOXES = frozenset(
    {
        "accounts", "admin", "billing", "bookings", "careers", "contact", "enquiries", "events",
        "feedback", "finance", "founders", "hello", "help", "hey", "hi", "hiring", "hr", "info",
        "inquiries", "investors", "invoices", "ir", "jobs", "legal", "mail", "marketing", "media",
        "news", "newsletter", "no-reply", "noreply", "office", "operations", "ops", "partnerships",
        "people", "press", "privacy", "recruiting", "sales", "security", "service", "support", "talent",
        "team", "webmaster", "welcome",
    }
)  # fmt: skip


_NOT_ALNUM = re.compile(r"[\W_]+")


def _is_named(host: str, name: str) -> bool:
    """``github.com`` for "GitHub, Inc.", ``x.com`` for "X Corp" but not for "Exa"."""
    label = _NOT_ALNUM.sub("", host.rpartition(".")[0])
    words = _NOT_ALNUM.sub(" ", name.lower()).split()
    return label in words or (len(label) >= 4 and label in "".join(words))


def _host_and_path(value: str) -> tuple[str, str]:
    rest = value.partition("://")[2] or value
    host, _, path = rest.partition("/")
    return host.partition(":")[0], path


def why_shared(kind: str, predicate: str, value: str, name: str | None) -> str | None:
    """Why this normalized identity value does not count for an entity called ``name``, or None.

    A platform's own company keeps its domain: ``github.com`` counts for "GitHub, Inc.", not for
    a startup whose website field holds its GitHub page. Without a name there is nothing to check,
    so it counts.
    """
    if predicate == "email":
        mailbox = value.partition("@")[0].partition("+")[0]
        return "shared mailbox" if mailbox in ROLE_MAILBOXES else None
    if predicate not in ("domain", "website", "url"):
        return None
    if kind == "person":
        return "a person's website is often their employer's"
    host, path = (value, "") if predicate == "domain" else _host_and_path(value)
    if path or host not in SHARED_HOSTS:
        return None  # a page on a platform is its owner's
    if not name or _is_named(host, name):
        return None
    return "shared host"
