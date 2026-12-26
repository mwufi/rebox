"""Dedupe pass: merge entities that are the same thing, queue the likely ones for review (S15).

``rebox-worker dedupe [--dry-run] [--kinds company,person] [--limit N] [--json]``

The resolver matches on hard keys, but a key can arrive *after* an entity was minted (Wikidata
adds ``domain: figma.com`` to an entity that an article minted by name), and the bio parser mints
companies it only knows by name once per batch. This pass cleans that up, in three phases. It
reads as ``rebox_app`` with all public layers visible, follows ``merged_into`` chains (an entity's
facts include those of everything merged into it) and never writes graph tables itself: every
merge is ``POST /v0/admin/merge {from, into}`` (ADMIN_TOKEN), so ``merge_log`` and the ``change``
feed are written by the one place that owns merges. Review items go to ``review_item``
(``kind='possible_duplicate'``), like the resolver's.

1. **Shared identity key.** Un-merged entities of the same kind that share a value of
   ``wikidata, domain, github, x_handle, x_id, linkedin, hn_user, open_library, isbn,
   cosign_id`` (one query per predicate, ``claim_value_text_idx``); groups that share members are
   unioned. Left out: values that identify nobody (``keys.why_shared``), a value more than
   ``keys.MAX_HOLDERS`` entities carry (it only joins those that also share a name) and an X handle
   seen on two X accounts.

   * **Auto-merge** unless two members have *conflicting strong keys*: different ``wikidata``,
     ``cosign_id`` or ``x_id`` values (any kind), or different ``github`` / ``x_handle`` values
     (persons). Several
     ``domain`` values are fine (companies have many).
   * Otherwise a review item (reason names the shared key, evidence lists the conflicts). Groups
     with a member an admin split from another member (``merge_log`` op ``split``), or that an
     admin dismissed as not duplicates, are never auto-merged either.
   * **One bad key must not chain strangers together.** A shares a domain with B and B a login with
     C: C is merged with A only if it also has A's or B's name. Otherwise, and for more than
     ``MAX_AUTO_MERGE`` entities at once, a person decides.
   * **Target:** the member with a ``wikidata`` claim, else the one with most claims, tie -> the
     oldest ``created_at`` (then the smallest id).

2. **Name-only company convergence** (companies only). A *name-only* company has no
   ``wikidata, domain, github, x_handle, x_id, hn_user, website, url`` claim at all. Only
   *mention-only* ones are merged: every claim about them is in a parser layer
   (``public/*_ai``), i.e. they exist because a bio or article mentioned the name. A name-only
   company with a claim from any other layer (HN's "Ditto" with ``yc_batch`` + ``launched``) is
   a separately sourced company: with exactly one keyed match that is a safe target it goes to a
   review of the pair, reason ``name_only_structured``; otherwise it is left alone (stat
   ``name_only_structured_left``). For the mention-only ones, by folded name (``fold_name``;
   exact equality):

   * exactly one *keyed* company has that name and it is a *safe target* (``safe_target``: a
     ``wikidata`` claim, a ``domain`` whose registrable label is the name without spaces or
     punctuation, or >= 5 distinct referrers by non-follows edges) -> merge every name-only one
     into it; not safe (an X account named "Capital") -> review, reason
     ``name_only_unsafe_target``;
   * several keyed companies have it -> one review item listing them (no merge);
   * none -> merge the (mention-only) name-only companies among themselves into the one with
     most claims (tie: oldest), but only for a distinctive name (two words or 6+ characters); shorter ones
     ("ramp", "meta") are left alone, counted as ``name_only_skipped_short``.

   A name-only company is matched by its main names (``Profile.main_folds``), so one stray
   name never chains two companies together.

3. **Name + neighbor** (no shared key): same kind, the same folded name, and something in common:
   an edge (either direction, ``follows`` excluded; for people also places, a hub everyone is
   based_in) to the same entity, or for people the same website -> review item, reason
   ``name+neighbor``. Never merged automatically. People whose names only look alike ("Jon Smith" /
   "Jonathan Smith", ``people.near_names``) are suggested too when what they share is small.
   ``evidence.score`` (0 to 1) weighs it against coincidence, by how many have the name and how many
   are next to the neighbor; below ``MIN_SCORE`` nobody is asked. The edges are read in neighbor
   order through a server-side cursor, so memory depends on the largest neighbor and not on the
   size of the graph.

A merge of exactly the two entities of an open ``ambiguous_match`` / ``possible_duplicate``
item passes its ``review_id``, so the API marks the item merged.

Review items are not reopened: an open or dismissed ``possible_duplicate`` item for the same set
of entities suppresses a new one. A second run finds nothing to merge (merged entities are no
longer roots). ``--limit N`` acts on at most N groups (merges or reviews); the rest wait.

The run is recorded as worker ``dedupe-enricher-<6 digits>`` (kind ``enricher``, run kind
``enrich``) with stats ``{groups, auto_merged, review_opened, skipped_conflict,
name_only_merged, name_only_unsafe, name_only_skipped_short, name_only_structured,
name_only_structured_left, reviews_resolved, ...}``.
``--dry-run`` prints every group, the decision and the target, and writes nothing (no worker,
run, merge or review item).
"""

from __future__ import annotations

import argparse
import json
import logging
import re
import sys
import time
from collections import defaultdict
from collections.abc import Callable, Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import datetime
from itertools import combinations, groupby
from operator import itemgetter
from typing import Any, TextIO

import httpx
import psycopg
from psycopg.types.json import Jsonb

from . import names
from .db import Db
from .keys import MAX_HOLDERS, why_shared
from .normalize import normalize_name
from .people import near_names
from .resolve import _canonicalize

log = logging.getLogger(__name__)

IDENTITY_PREDICATES = (
    "wikidata", "domain", "github", "x_handle", "x_id", "linkedin", "hn_user", "open_library", "isbn",
    "cosign_id",
)  # fmt: skip
# Any of these makes a company "keyed" (phase 2); the rest are only names.
KEY_PREDICATES = (*IDENTITY_PREDICATES, "website", "url")
# Two different values of one of these between two members = different things.
STRONG_KEYS: dict[str, tuple[str, ...]] = {"person": ("wikidata", "x_id", "github", "x_handle")}
DEFAULT_STRONG_KEYS = ("wikidata", "x_id", "open_library", "cosign_id")
DEFAULT_KINDS = ("company", "person")
REVIEW_KIND = "possible_duplicate"
MAX_DEPTH = 20
# A value on more entities than this is read no further: it is junk, whoever has it.
MAX_VALUE_SUBJECTS = 500
MAX_AUTO_MERGE = 25
# Phase 3. A neighbor of more entities than this says nothing about who somebody is, and one of more
# than MAX_NEAR_HUB nothing about names that only look alike.
MAX_HUB = 5000
MAX_NEAR_HUB = 50
NEAR_NAME_FACTOR = 0.5
# How often an entity is in the graph twice, as a rule of thumb: what coincidence is weighed against.
DUPLICATE_RATE = 0.02
MIN_SCORE = 0.4
MIN_FOLDED_LEN = 2
# A keyed company is a safe target for name-only merges with this many distinct referrers (phase 2).
SAFE_MIN_REFERRERS = 5
# Name-only companies with no keyed match are merged among themselves only for distinctive names:
# at least two words or this many characters ("palantir" yes, "ramp" / "meta" / "base" no).
MIN_ORPHAN_NAME_LEN = 6
# Parser layers (``public/x_ai``, ``public/exa_ai``, ...): an entity whose every claim is in one of
# these exists only because a parser mentioned it ("SWE at Ditto" in a bio). Phase 2 merges only
# such *mention-only* companies; a name-only company with any other claim (HN's "Ditto" with
# ``yc_batch`` and ``launched``) is a separately sourced company and is reviewed, never merged.
PARSER_LAYER_LIKE = r"public/%\_ai"
# Two-label public suffixes for ``registrable_label`` (the label left of them is the name).
TWO_PART_SUFFIXES = frozenset(
    {
        "co.uk", "org.uk", "ac.uk", "gov.uk", "me.uk", "ltd.uk", "plc.uk",
        "com.au", "net.au", "org.au", "co.nz", "org.nz", "co.jp", "ne.jp", "or.jp",
        "co.kr", "co.in", "com.br", "com.cn", "com.sg", "com.mx", "com.tr", "com.hk",
        "com.tw", "co.za", "co.il", "com.ar", "co.id", "com.my", "com.ph", "com.vn",
    }
)  # fmt: skip
OPEN_REVIEW_KINDS = ("ambiguous_match", REVIEW_KIND)  # resolved by a merge of exactly their pair
# Phase 3 neighbors that say nothing about a *person's* identity: half the people are based_in
# San Francisco. (Two same-named companies based in the same city are worth a look.)
PERSON_HUB_PREFIXES = ("rbx:place:",)

WORKER_NAME = "dedupe"
WORKER_KIND = "enricher"
WORKER_SOURCE = "dedupe"
WORKER_LAYERS = ("public/dedupe",)  # writes no claims; the registry requires a layer

# ── names ─────────────────────────────────────────────────────────────────

_PAREN_RE = re.compile(r"\s*\([^()]*\)\s*$")


def fold_name(name: str, kind: str) -> str:
    """The name key for phases 2 and 3.

    Companies: ``names.fold_name`` (CONTRACTS §3, the resolver's folding: NFKC, casefold,
    accents, one trailing ``(...)``, trailing punctuation, a leading ``the``, legal suffixes),
    so dedupe and the resolver's company name pass agree on what "the same name" is. Other
    kinds: ``names.fold_base`` plus a trailing ``(...)`` dropped ("Ada Lovelace (she/her)").

    ``"Anysphere, Inc."`` -> ``"anysphere"``; ``"Notion (Notion Labs)"`` -> ``"notion"``.
    Never strips a name down to nothing (``"Co"`` stays ``"co"``).
    """
    if kind == "company":
        return names.fold_name(kind, name)
    s = names.fold_base(name)
    return _PAREN_RE.sub("", s).strip() or s


def registrable_label(domain: str) -> str | None:
    """The label left of the public suffix: ``google.com`` -> ``google``, ``acme.co.uk`` ->
    ``acme``, ``app.notion.so`` -> ``notion`` (a simple rule: the label before the last dot, or
    before the last two when they are a known two-part suffix)."""
    labels = [x for x in domain.lower().strip(".").split(".") if x]
    if len(labels) >= 3 and ".".join(labels[-2:]) in TWO_PART_SUFFIXES:
        return labels[-3]
    return labels[-2] if len(labels) >= 2 else None


def squash(folded: str) -> str:
    """A folded name without spaces or punctuation (``"scale ai"`` -> ``"scaleai"``)."""
    return "".join(ch for ch in folded if ch.isalnum())


def distinctive(folded: str) -> bool:
    """Distinctive enough to merge name-only companies on it alone (two words or 6+ characters)."""
    return len(folded.split()) >= 2 or len(folded) >= MIN_ORPHAN_NAME_LEN


# ── profiles ──────────────────────────────────────────────────────────────

# Roots (un-merged entities, by id or by kind) with everything merged into them, and their
# claims: the count of all claims, plus names and key values.
PROFILE_SQL = """
with recursive d(root, id, depth) as (
    select e.id, e.id, 0 from entity e
     where e.merged_into is null
       and (%(ids)s::text[] is null or e.id = any(%(ids)s::text[]))
       and (%(kind)s::text is null or e.kind = %(kind)s::text)
  union all
    select d.root, e.id, d.depth + 1 from d join entity e on e.merged_into = d.id
     where d.depth < %(depth)s
)
select d.root as id, r.kind, r.created_at,
       count(c.id) as claims,
       coalesce(bool_and(c.layer_id like %(parser_layers)s) filter (where c.id is not null), false)
         as mention_only,
       coalesce(jsonb_agg(jsonb_build_array(c.predicate, c.value_text))
                  filter (where c.object_id is null and c.value_text is not null
                            and c.predicate = any(%(keep)s::text[])), '[]'::jsonb) as vals
  from d
  join entity r on r.id = d.root
  left join claim c on c.subject = d.id and not c.retract
 group by d.root, r.kind, r.created_at
"""

# Phase 1: identity values shared by more than one subject (one probe per predicate on
# claim_value_text_idx, which is usable under RLS; CONTRACTS §2a).
GROUP_SQL = f"""
select c.value_text as value, (array_agg(distinct c.subject))[1:{MAX_VALUE_SUBJECTS}] as subjects
  from claim c
 where c.predicate = %(p)s and c.object_id is null and not c.retract and c.value_text is not null
 group by c.value_text
having count(distinct c.subject) > 1
"""

# Phase 3: who is next to what, in neighbor order, with the names of everybody. `other` is an
# entity or, for people, "website:<url>".
NEIGHBOR_SQL = """
with link as (
    select c.subject as me, c.object_id as other from claim c
     where c.predicate collate "C" = any(%(edges)s::text[]) and c.object_id is not null and not c.retract
  union all
    select c.object_id, c.subject from claim c
     where c.predicate collate "C" = any(%(edges)s::text[]) and c.object_id is not null and not c.retract
  union all
    select c.subject, 'website:' || c.value_text from claim c
     where %(kind)s = 'person' and c.predicate = 'website' and c.object_id is null and not c.retract
), root as materialized (
    select distinct coalesce(m.root, l.me) as me, coalesce(o.root, l.other) as other
      from link l
      join entity e on e.id = l.me and e.kind = %(kind)s
      left join entity_merge m on m.member = l.me
      left join entity_merge o on o.member = l.other
), shared as (
    select other, count(*) as size from root group by other having count(*) between 2 and %(hub)s
), named as (
    select coalesce(m.root, sn.entity_id) as id, array_agg(distinct sn.name) as names
      from search_name sn
      left join entity_merge m on m.member = sn.entity_id
     group by 1
)
select r.other, r.me, s.size, n.names
  from shared s
  join root r on r.other = s.other
  join named n on n.id = r.me
 order by r.other
"""


# Phase 2: distinct entities with a non-follows edge into each candidate target (and into what
# is merged into it).
REFERRERS_SQL = """
with recursive d(root, id, depth) as (
    select e.id, e.id, 0 from entity e where e.id = any(%(ids)s::text[])
  union all
    select d.root, e.id, d.depth + 1 from d join entity e on e.merged_into = d.id
     where d.depth < %(depth)s
)
select distinct d.root, c.subject from d
  join claim c on c.object_id = d.id
 where not c.retract and c.predicate <> 'follows' and c.subject <> d.id
"""


@dataclass
class Profile:
    id: str
    kind: str
    created_at: datetime
    claims: int = 0
    names: dict[str, int] = field(default_factory=dict)  # name -> number of name claims
    keys: dict[str, set[str]] = field(default_factory=dict)
    # Every claim about it (and what is merged into it) is in a parser layer (PARSER_LAYER_LIKE).
    mention_only: bool = False

    @property
    def keyed(self) -> bool:
        return any(self.keys.get(p) for p in KEY_PREDICATES)

    @property
    def display(self) -> str:
        return min(self.names, key=lambda n: (len(n), n)) if self.names else ""

    def folds(self) -> set[str]:
        return {f for f in (fold_name(n, self.kind) for n in self.names) if len(f) >= MIN_FOLDED_LEN}

    def _fold_counts(self) -> dict[str, int]:
        counts: dict[str, int] = defaultdict(int)
        for n, c in self.names.items():
            f = fold_name(n, self.kind)
            if len(f) >= MIN_FOLDED_LEN:
                counts[f] += c
        return counts

    def primary_fold(self) -> str | None:
        """The folded name most of its name claims agree on (tie: shortest, then alphabetical)."""
        counts = self._fold_counts()
        return min(counts, key=lambda f: (-counts[f], len(f), f)) if counts else None

    def main_folds(self) -> set[str]:
        """The primary folded name plus any other with at least a third of the name claims.

        A parser sometimes gives one entity a stray second name ("Ramp" also once named
        "Glass"); matching name-only companies on every name would chain unrelated companies
        together, matching on the primary one only would miss "Notion" named "NotionHQ" 7 of 12
        times."""
        counts = self._fold_counts()
        if not counts:
            return set()
        total = sum(counts.values())
        return {self.primary_fold() or ""} | {f for f, c in counts.items() if 3 * c >= total}

    def absorb(self, other: Profile) -> None:
        """What a merge does to the reads: the target shows the merged entity's facts too."""
        self.claims += other.claims
        self.mention_only = self.mention_only and other.mention_only
        for n, c in other.names.items():
            self.names[n] = self.names.get(n, 0) + c
        for p, vs in other.keys.items():
            self.keys.setdefault(p, set()).update(vs)

    def brief(self) -> dict[str, Any]:
        return {"id": self.id, "name": self.display, "claims": self.claims, "mention_only": self.mention_only}


def load_profiles(
    conn: psycopg.Connection, *, ids: Iterable[str] | None = None, kind: str | None = None
) -> dict[str, Profile]:
    rows = conn.execute(
        PROFILE_SQL,
        {
            "ids": sorted(set(ids)) if ids is not None else None,
            "kind": kind,
            "depth": MAX_DEPTH,
            "keep": ["name", *KEY_PREDICATES],
            "parser_layers": PARSER_LAYER_LIKE,
        },
    ).fetchall()
    out: dict[str, Profile] = {}
    for r in rows:
        p = Profile(
            r["id"], r["kind"], r["created_at"], int(r["claims"]), mention_only=bool(r["mention_only"])
        )
        for pred, value in r["vals"]:
            if pred == "name":
                p.names[value] = p.names.get(value, 0) + 1
            else:
                p.keys.setdefault(pred, set()).add(value)
        out[p.id] = p
    return out


def target_key(p: Profile) -> tuple[Any, ...]:
    """Sort key: the canonical target first (wikidata, most claims, oldest, smallest id)."""
    return (0 if p.keys.get("wikidata") else 1, -p.claims, p.created_at, p.id)


def strong_conflicts(kind: str, members: Sequence[Profile]) -> list[dict[str, Any]]:
    """Strong keys on which two members disagree (both have the key, and the pair has two values)."""
    out = []
    for pred in STRONG_KEYS.get(kind, DEFAULT_STRONG_KEYS):
        having = [m for m in members if m.keys.get(pred)]
        clash = any(
            len(a.keys[pred] | b.keys[pred]) > 1 for i, a in enumerate(having) for b in having[i + 1 :]
        )
        if clash:
            out.append({"predicate": pred, "values": {m.id: sorted(m.keys[pred]) for m in having}})
    return out


def safe_target(target: Profile, folded: Iterable[str], referrers: int) -> str | None:
    """Why a keyed company is a safe target for name-only companies named ``folded``, or None.

    Safe when it has a ``wikidata`` claim, or a ``domain`` whose registrable label is the name
    without spaces or punctuation (``ramp.com`` for "ramp"), or at least ``SAFE_MIN_REFERRERS``
    distinct entities with a non-follows edge into it."""
    if target.keys.get("wikidata"):
        return "wikidata"
    names = {squash(f) for f in folded} - {""}
    for dom in sorted(target.keys.get("domain", ())):
        if registrable_label(dom) in names:
            return f"domain {dom}"
    if referrers >= SAFE_MIN_REFERRERS:
        return f"{referrers} referrers"
    return None


# ── admin API ─────────────────────────────────────────────────────────────


class MergeError(RuntimeError):
    pass


class AdminClient:
    """``POST /v0/admin/merge`` with the admin token. Retries network errors, 429 and 5xx."""

    def __init__(
        self,
        api_url: str,
        token: str,
        *,
        user_agent: str = "rebox-bot/0.1",
        max_retries: int = 3,
        backoff_s: float = 0.5,
        transport: httpx.BaseTransport | None = None,
        sleep: Callable[[float], None] = time.sleep,
    ) -> None:
        self.http = httpx.Client(
            base_url=api_url.rstrip("/"),
            headers={"Authorization": f"Bearer {token}", "User-Agent": user_agent},
            timeout=60.0,
            transport=transport,
        )
        self.max_retries = max_retries
        self.backoff_s = backoff_s
        self.sleep = sleep

    def merge(self, from_id: str, into_id: str, *, review_id: int | None = None) -> dict[str, Any]:
        """Merge ``from_id`` into ``into_id``; ``review_id`` also resolves that review item."""
        body: dict[str, Any] = {"from": from_id, "into": into_id}
        if review_id is not None:
            body["review_id"] = review_id
        error = ""
        for attempt in range(self.max_retries + 1):
            try:
                resp = self.http.post("/v0/admin/merge", json=body)
            except httpx.TransportError as e:
                error = f"network error: {e!r}"
            else:
                if resp.status_code == 200:
                    return resp.json()
                if resp.status_code < 500 and resp.status_code != 429:
                    raise MergeError(f"merge {from_id} -> {into_id}: HTTP {resp.status_code}: {_msg(resp)}")
                error = f"HTTP {resp.status_code}"
            if attempt < self.max_retries:
                self.sleep(self.backoff_s * 2**attempt)
        raise MergeError(
            f"merge {from_id} -> {into_id}: giving up after {self.max_retries + 1} tries: {error}"
        )

    def close(self) -> None:
        self.http.close()


def _msg(resp: httpx.Response) -> str:
    try:
        data = resp.json()
    except ValueError:
        return resp.text[:300]
    if isinstance(data, dict):
        details = data.get("details") or []
        if details:
            return "; ".join(str(d.get("message")) for d in details if isinstance(d, dict))[:300]
        return str(data.get("message") or data.get("error") or data)[:300]
    return str(data)[:300]


# ── decisions ─────────────────────────────────────────────────────────────


@dataclass
class Decision:
    phase: str  # 'key' | 'name_only' | 'name_neighbor'
    kind: str
    action: str  # 'merge' | 'review'
    members: list[Profile]
    reason: str
    target: Profile | None = None
    evidence: list[dict[str, Any]] = field(default_factory=list)
    result: str = ""  # merged / review_opened / review_exists / deferred / planned / error...
    merged: int = 0
    errors: list[str] = field(default_factory=list)
    resolved: list[int] = field(default_factory=list)  # review items the merges resolved

    @property
    def ids(self) -> list[str]:
        return sorted(m.id for m in self.members)

    def as_dict(self) -> dict[str, Any]:
        return {
            "phase": self.phase,
            "kind": self.kind,
            "action": self.action,
            "target": self.target.brief() if self.target else None,
            "members": [m.brief() for m in sorted(self.members, key=target_key)],
            "reason": self.reason,
            "evidence": self.evidence,
            "result": self.result,
            **({"errors": self.errors} if self.errors else {}),
        }

    def line(self) -> str:
        def ref(p: Profile) -> str:
            return f'{p.id} "{p.display}" ({p.claims})'

        if self.action == "merge" and self.target is not None:
            others = [m for m in sorted(self.members, key=target_key) if m.id != self.target.id]
            shown = ", ".join(ref(m) for m in others[:5]) + (
                f", +{len(others) - 5} more" if len(others) > 5 else ""
            )
            head = f"merge into {ref(self.target)} <- {shown}"
        else:
            head = "review " + ", ".join(ref(m) for m in sorted(self.members, key=target_key)[:6])
        return f"[{self.phase}] {self.kind} {head} | {self.reason} => {self.result}"


@dataclass
class Report:
    dry_run: bool
    kinds: tuple[str, ...]
    groups_by_predicate: dict[str, dict[str, int]] = field(default_factory=dict)
    decisions: list[Decision] = field(default_factory=list)
    worker: str | None = None
    run_id: int | None = None
    skipped_short: list[tuple[str, int]] = field(default_factory=list)  # (folded name, companies)
    # Structured name-only companies phase 2 left alone: (id, name, why).
    structured_left: list[tuple[str, str, str]] = field(default_factory=list)
    stats: dict[str, int] = field(
        default_factory=lambda: {
            "groups": 0,
            "auto_merged": 0,
            "review_opened": 0,
            "skipped_conflict": 0,
            "skipped_shared_value": 0,
            "chain_review": 0,
            "name_only_merged": 0,
            "name_only_groups": 0,
            "name_only_unsafe": 0,
            "name_only_skipped_short": 0,
            "name_only_structured": 0,
            "name_only_structured_left": 0,
            "reviews_resolved": 0,
            "name_neighbor_groups": 0,
            "review_existing": 0,
            "merge_errors": 0,
            "deferred": 0,
        }
    )

    def as_dict(self) -> dict[str, Any]:
        return {
            "dry_run": self.dry_run,
            "kinds": list(self.kinds),
            "groups_by_predicate": self.groups_by_predicate,
            "stats": self.stats,
            **({"worker": self.worker, "run_id": self.run_id} if self.worker else {}),
            "name_only_skipped_short": [{"folded": f, "companies": n} for f, n in self.skipped_short],
            "name_only_structured_left": [{"id": i, "name": n, "why": w} for i, n, w in self.structured_left],
            "decisions": [d.as_dict() for d in self.decisions],
        }


@dataclass
class _Alike:
    """What two entities of a similar name have in common (phase 3)."""

    common: dict[str, int] = field(default_factory=dict)  # neighbor -> how many are next to it
    same_name: bool = False

    def score(self, namesakes: int, population: int) -> float:
        """How likely this is one thing, given how many *others* have the name: at a company of 1,000
        there is about one chance John Smith too many, and hardly ever a second Ottilie Quarn."""
        against = 1.0
        for size in self.common.values():
            by_chance = size * namesakes / max(population, 1)
            weight = min(0.95, DUPLICATE_RATE / (DUPLICATE_RATE + by_chance))
            against *= 1 - weight * (1 if self.same_name else NEAR_NAME_FACTOR)
        return 1 - against


class _UnionFind:
    def __init__(self) -> None:
        self.parent: dict[str, str] = {}

    def find(self, x: str) -> str:
        self.parent.setdefault(x, x)
        while self.parent[x] != x:
            self.parent[x] = self.parent[self.parent[x]]
            x = self.parent[x]
        return x

    def union(self, a: str, b: str) -> None:
        ra, rb = self.find(a), self.find(b)
        if ra != rb:
            self.parent[max(ra, rb)] = min(ra, rb)

    def groups(self) -> list[list[str]]:
        out: dict[str, list[str]] = defaultdict(list)
        for x in self.parent:
            out[self.find(x)].append(x)
        return [sorted(v) for v in out.values() if len(v) > 1]


# ── the pass ──────────────────────────────────────────────────────────────


class Dedupe:
    """One dedupe pass. ``merger`` is an ``AdminClient`` (anything with ``merge(from, into)``);
    with ``dry_run`` it is never called and nothing is written."""

    def __init__(
        self,
        db: Db,
        *,
        merger: Any = None,
        kinds: Sequence[str] = DEFAULT_KINDS,
        dry_run: bool = False,
        limit: int | None = None,
        out: TextIO | None = None,
    ) -> None:
        if not dry_run and merger is None:
            raise ValueError("a merger (admin API client) is required unless dry_run")
        self.db = db
        self.merger = merger
        self.kinds = tuple(dict.fromkeys(kinds))
        self.dry_run = dry_run
        self.limit = limit
        self.out = out
        self.report = Report(dry_run=dry_run, kinds=self.kinds)
        self.planned: dict[str, str] = {}  # from -> into, merged (or planned) in this run
        self._acted = 0
        self._splits: list[tuple[str, str]] | None = None
        self._dismissed: list[tuple[int, list[str]]] = []
        self._reviewed: set[tuple[str, ...]] = set()
        self._open_pairs: dict[frozenset[str], int] | None = (
            None  # open review items of two ids  # review sets opened (or planned) in this run
        )

    # ── driver ──

    def run(self) -> Report:
        self._key_phase()
        if "company" in self.kinds:
            self._name_only_phase()
        self._name_neighbor_phase()
        return self.report

    # ── helpers ──

    def _root(self, conn: psycopg.Connection, ids: Iterable[str]) -> dict[str, str]:
        """id -> its root now: the end of its merged_into chain, then of this run's merges."""
        canon = _canonicalize(conn, ids)
        return {start: self._follow(cand.id) for start, cand in canon.items()}

    def _profiles(self, conn: psycopg.Connection, *, ids=None, kind=None) -> dict[str, Profile]:
        """Root profiles, with this run's planned merges applied (they are already in the DB
        unless this is a dry run)."""
        profs = load_profiles(conn, ids=ids, kind=kind)
        if not self.planned:
            return profs
        root = self._root(conn, list(profs))
        for pid in list(profs):
            r = root.get(pid, pid)
            if r != pid:
                p = profs.pop(pid)
                if r in profs:
                    profs[r].absorb(p)
                elif ids is not None:  # the target was not asked for; load it
                    extra = load_profiles(conn, ids=[r])
                    if r in extra:
                        extra[r].absorb(p)
                        profs[r] = extra[r]
        return profs

    def _admin_decisions(self, conn: psycopg.Connection) -> None:
        """Splits (merge_log) and dismissed possible_duplicate items, loaded once per run."""
        if self._splits is None:
            self._splits = [
                (r["from_id"], r["into_id"])
                for r in conn.execute(
                    "select from_id, into_id from merge_log where op = 'split' and into_id is not null"
                ).fetchall()
            ]
            self._dismissed = [
                (int(r["id"]), list(r["entity_ids"]))
                for r in conn.execute(
                    "select id, entity_ids from review_item where kind = %s and status = 'dismissed'",
                    (REVIEW_KIND,),
                ).fetchall()
            ]

    def _waiting(self, conn: psycopg.Connection) -> set[tuple[str, str]]:
        """Pairs that a chain review asks somebody about. Once part of the chain is merged, its other
        end shares a key with the target itself; that must not settle the question."""
        items = conn.execute(
            """select entity_ids as ids from review_item
                where kind = %s and status = 'open' and evidence @> '[{"chain": true}]'""",
            (REVIEW_KIND,),
        ).fetchall()
        root = self._root(conn, {i for r in items for i in r["ids"]})
        return {
            pair for r in items for pair in combinations(sorted({root[i] for i in r["ids"] if i in root}), 2)
        }

    def _blocked(self, conn: psycopg.Connection, members: Sequence[str]) -> list[dict[str, Any]]:
        """Admin decisions against merging members: a split between two of them (their roots now),
        or a dismissed possible_duplicate item naming two of them. Such groups are reviewed, never
        merged automatically, so an undo (``POST /v0/admin/split``) sticks."""
        self._admin_decisions(conn)
        ms = set(members)
        ids = {i for pair in self._splits for i in pair} | {i for _, es in self._dismissed for i in es}
        if not ids:
            return []
        root = self._root(conn, ids)
        out: list[dict[str, Any]] = []
        for a, b in self._splits:
            ra, rb = root.get(a), root.get(b)
            if ra in ms and rb in ms and ra != rb:
                out.append({"split": [a, b]})
        for rid, es in self._dismissed:
            if len({root.get(i) for i in es} & ms) > 1:
                out.append({"dismissed_review": rid})
        return out

    def _open_review_pairs(self) -> dict[frozenset[str], int]:
        """Open ambiguous_match / possible_duplicate items naming exactly two entities, by pair:
        a merge of exactly that pair passes the item's ``review_id`` so the API resolves it."""
        if self._open_pairs is None:
            with self.db.view() as conn:
                rows = conn.execute(
                    """select id, entity_ids from review_item
                        where status = 'open' and kind = any(%s) and cardinality(entity_ids) = 2
                        order by id""",
                    (list(OPEN_REVIEW_KINDS),),
                ).fetchall()
            self._open_pairs = {}
            for r in rows:
                self._open_pairs.setdefault(frozenset(r["entity_ids"]), int(r["id"]))
        return self._open_pairs

    def _referrers(self, conn: psycopg.Connection, ids: Iterable[str]) -> dict[str, int]:
        """Root -> number of distinct entities with a non-follows edge into it (or into what is
        merged into it, also by this run's planned merges)."""
        roots = set(ids)
        if not roots:
            return {}
        query = roots | {c for c in self.planned if self._follow(c) in roots}
        rows = conn.execute(REFERRERS_SQL, {"ids": sorted(query), "depth": MAX_DEPTH}).fetchall()
        subjects: dict[str, set[str]] = defaultdict(set)
        for r in rows:
            subjects[self._follow(r["root"])].add(r["subject"])
        return {r: len(subjects[r] - {r}) for r in roots}

    def _follow(self, x: str) -> str:
        seen: set[str] = set()
        while x in self.planned and x not in seen:
            seen.add(x)
            x = self.planned[x]
        return x

    def _left_alone(self, p: Profile, why: str) -> None:
        """A structured name-only company that phase 2 neither merges nor reviews."""
        self.report.stats["name_only_structured_left"] += 1
        self.report.structured_left.append((p.id, p.display, why))

    def _take(self) -> bool:
        """One more group may be acted on (``--limit``)."""
        if self.limit is not None and self._acted >= self.limit:
            return False
        self._acted += 1
        return True

    def _emit(self, d: Decision) -> None:
        self.report.decisions.append(d)
        if self.out is not None:
            print(d.line(), file=self.out)

    def _review(self, conn: psycopg.Connection, d: Decision) -> None:
        ids = d.ids
        params = {"kind": REVIEW_KIND, "ids": ids, "reason": d.reason, "evidence": d.evidence}
        exists = (
            tuple(ids) in self._reviewed
            or conn.execute(
                """select 1 from review_item where kind = %(kind)s and entity_ids = %(ids)s::text[]
                 and status in ('open', 'dismissed') limit 1""",
                params,
            ).fetchone()
        )
        if exists:  # e.g. a conflicting key group that phase 3 finds again by name
            d.result = "review_exists"
            self.report.stats["review_existing"] += 1
            return
        if not self._take():
            d.result = "deferred"
            self.report.stats["deferred"] += 1
            return
        self._reviewed.add(tuple(ids))
        if self.dry_run:
            d.result = "would_open_review"
            self.report.stats["review_opened"] += 1
            return
        conn.execute(
            """insert into review_item (kind, entity_ids, reason, evidence)
               values (%(kind)s, %(ids)s::text[], %(reason)s, %(evidence)s)""",
            {**params, "evidence": Jsonb(d.evidence)},
        )
        d.result = "review_opened"
        self.report.stats["review_opened"] += 1

    def _merge(self, d: Decision, stat: str) -> None:
        assert d.target is not None
        if not self._take():
            d.result = "deferred"
            self.report.stats["deferred"] += 1
            return
        pairs = self._open_review_pairs()
        for m in sorted(d.members, key=target_key):
            if m.id == d.target.id:
                continue
            rid = pairs.pop(frozenset((m.id, d.target.id)), None)
            if self.dry_run:
                self.planned[m.id] = d.target.id
                d.merged += 1
                if rid is not None:
                    d.resolved.append(rid)
                continue
            try:
                try:
                    self.merger.merge(m.id, d.target.id, review_id=rid)
                except MergeError as e:
                    if rid is None or "review item" not in str(e):
                        raise
                    rid = None  # resolved meanwhile: merge without it
                    self.merger.merge(m.id, d.target.id, review_id=None)
            except MergeError as e:
                log.warning("dedupe: %s", e)
                d.errors.append(str(e))
                self.report.stats["merge_errors"] += 1
                continue
            self.planned[m.id] = d.target.id
            d.merged += 1
            if rid is not None:
                d.resolved.append(rid)
        self.report.stats["reviews_resolved"] += len(d.resolved)
        self.report.stats[stat] += d.merged
        d.result = ("would_merge" if self.dry_run else "merged") + f" {d.merged}"
        if d.resolved:
            d.result += f", resolves review {', '.join(map(str, d.resolved))}"
        if d.errors:
            d.result += f", {len(d.errors)} failed"

    # ── phase 1: shared identity keys ──

    def _key_phase(self) -> None:
        for pred in IDENTITY_PREDICATES:
            self.report.groups_by_predicate[pred] = {k: 0 for k in self.kinds}
        with self.db.view() as conn:
            shared: dict[tuple[str, str], list[str]] = {}
            for pred in IDENTITY_PREDICATES:
                for r in conn.execute(GROUP_SQL, {"p": pred}).fetchall():
                    shared[(pred, r["value"])] = r["subjects"]
            canon = _canonicalize(conn, {s for ss in shared.values() for s in ss})
            holders: list[tuple[tuple[str, str], str, list[str]]] = []  # (pred, value), kind, roots
            for key, subjects in shared.items():
                by_kind: dict[str, set[str]] = defaultdict(set)
                for s in subjects:
                    c = canon.get(s)
                    if c is not None and c.kind in self.kinds:
                        by_kind[c.kind].add(c.id)
                holders += [(key, kind, sorted(roots)) for kind, roots in by_kind.items() if len(roots) > 1]
            profs = load_profiles(conn, ids={i for _, _, roots in holders for i in roots}) if holders else {}
            waiting = self._waiting(conn)

        links: dict[tuple[str, str], list[tuple[str, str]]] = defaultdict(list)  # pair -> shared keys
        uf: dict[str, _UnionFind] = defaultdict(_UnionFind)
        for (pred, value), kind, roots in holders:
            pairs = self._joined_by(pred, value, kind, [profs[r] for r in roots if r in profs])
            pairs = [p for p in pairs if p not in waiting]
            self.report.groups_by_predicate[pred][kind] += bool(pairs)
            for a, b in pairs:
                uf[kind].union(a, b)
                links[(a, b)].append((pred, value))
        neighbors: dict[str, set[str]] = defaultdict(set)
        for a, b in links:
            neighbors[a].add(b)
            neighbors[b].add(a)
        comps = [(kind, g) for kind in self.kinds for g in uf[kind].groups()]
        self.report.stats["groups"] = len(comps)

        for kind, group in comps:
            members = [profs[i] for i in group]
            keys = sorted({k for a in group for b in neighbors[a] if a < b for k in links[(a, b)]})
            shared_txt = ", ".join(f"{p}={v}" for p, v in keys[:4]) + (" ..." if len(keys) > 4 else "")
            evidence: list[dict[str, Any]] = [{"shared": [{"predicate": p, "value": v} for p, v in keys]}]
            conflicts = strong_conflicts(kind, members)
            with self.db.view() as conn:
                blocked = self._blocked(conn, group)
            if conflicts or blocked:
                self.report.stats["skipped_conflict"] += 1
                why = "; ".join(
                    [f"conflicting {c['predicate']}" for c in conflicts]
                    + ["split by an admin" for b in blocked if "split" in b][:1]
                    + ["dismissed by an admin" for b in blocked if "dismissed_review" in b][:1]
                )
                evidence += [*({"conflict": c} for c in conflicts), *blocked]
                self._decide(
                    Decision("key", kind, "review", members, f"share {shared_txt}; {why}", evidence=evidence)
                )
                continue
            target = min(members, key=target_key)
            core = self._core(target, members, neighbors)
            if len(core) > MAX_AUTO_MERGE:
                core = [target]
            if len(core) > 1:
                self._decide(
                    Decision("key", kind, "merge", core, f"share {shared_txt}", target, evidence),
                    "auto_merged",
                )
            rest = [m for m in members if m not in core]
            if rest:
                self.report.stats["chain_review"] += 1
                why = (
                    f"{len(members)} at once"
                    if len(members) > MAX_AUTO_MERGE
                    else "linked only through others, and named differently"
                )
                self._decide(
                    Decision(
                        "key",
                        kind,
                        "review",
                        [target, *rest],
                        f"share {shared_txt}; {why}",
                        evidence=[*evidence, {"chain": True}],
                    )
                )

    def _decide(self, d: Decision, stat: str = "") -> None:
        if d.action == "merge":
            self._merge(d, stat)
        else:
            with self.db.view() as conn:
                self._review(conn, d)
        self._emit(d)

    def _joined_by(self, pred: str, value: str, kind: str, holders: list[Profile]) -> list[tuple[str, str]]:
        """The pairs of entities that this value shows to be one thing."""
        having = [p for p in holders if not why_shared(kind, pred, value, p.display or None)]
        if len(having) < 2:
            self.report.stats["skipped_shared_value"] += 1
            return []
        groups: Iterable[list[Profile]] = [having]
        if len(having) > MAX_HOLDERS:
            # A template's login or an incubator's domain. Only those of one name are one thing.
            self.report.stats["skipped_shared_value"] += 1
            by_name: dict[str, list[Profile]] = defaultdict(list)
            for p in having:
                if fold := p.primary_fold():
                    by_name[fold].append(p)
            groups = by_name.values()
        out = []
        for g in groups:
            for i, a in enumerate(g):
                for b in g[i + 1 :]:
                    accounts = a.keys.get("x_id"), b.keys.get("x_id")
                    if pred == "x_handle" and all(accounts) and not accounts[0] & accounts[1]:
                        continue  # the handle passed from one account to the other
                    out.append((min(a.id, b.id), max(a.id, b.id)))
        return out

    @staticmethod
    def _core(target: Profile, members: Sequence[Profile], links: Mapping[str, set[str]]) -> list[Profile]:
        """The members to merge into ``target``: those that share a key with it, and those that
        share one with another of them and also a name."""
        core, names = {target.id}, target.folds()
        changed = True
        while changed:
            changed = False
            for m in members:
                if m.id in core or not links[m.id] & core:
                    continue
                if target.id in links[m.id] or m.folds() & names:
                    core.add(m.id)
                    names |= m.folds()
                    changed = True
        return [m for m in members if m.id in core]

    # ── phase 2: name-only companies ──

    def _name_only_phase(self) -> None:
        kind = "company"
        with self.db.view() as conn:
            profs = self._profiles(conn, kind=kind)
        keyed: dict[str, set[str]] = defaultdict(set)
        name_only: list[Profile] = []
        for p in profs.values():
            if p.keyed:
                for f in p.folds():
                    keyed[f].add(p.id)
            elif p.primary_fold():
                name_only.append(p)

        into: dict[str, list[Profile]] = defaultdict(list)  # the one keyed match -> name-only
        ambiguous: dict[tuple[str, ...], list[Profile]] = defaultdict(list)  # several keyed matches
        orphans: dict[str, list[Profile]] = defaultdict(list)  # no keyed match, by primary name
        # Name-only companies with a claim outside the parser layers (HN's "Ditto" with yc_batch):
        # separately sourced companies, not mentions. Only reviewed against one safe keyed match.
        structured: dict[str, list[Profile]] = defaultdict(list)
        for n in name_only:
            hits = sorted(set().union(*(keyed.get(f, set()) for f in n.main_folds())))
            if not n.mention_only:
                if len(hits) == 1:
                    structured[hits[0]].append(n)
                else:
                    self._left_alone(
                        n, f"{len(hits)} keyed companies have that name" if hits else "no keyed match"
                    )
            elif len(hits) == 1:
                into[hits[0]].append(n)
            elif hits:
                ambiguous[tuple(hits)].append(n)
            else:
                orphans[n.primary_fold() or ""].append(n)

        def label(ns: Sequence[Profile], within: set[str] | None = None) -> list[str]:
            fs = {f for n in ns for f in n.main_folds()}
            return sorted(fs & within if within is not None else fs)

        with self.db.view() as conn:
            referrers = self._referrers(conn, set(into) | set(structured))
        decisions: list[Decision] = []
        for tid, ns in sorted(into.items()):
            t, fs = profs[tid], label(ns, profs[tid].folds())
            why = safe_target(t, fs, referrers.get(tid, 0))
            ev = {
                "folded": fs,
                "name_only": sorted(n.id for n in ns),
                "safe": why,
                "referrers": referrers.get(tid, 0),
            }
            if why:
                d = Decision(
                    "name_only",
                    kind,
                    "merge",
                    [t, *ns],
                    f"name-only {', '.join(map(repr, fs))} -> the one keyed company ({why})",
                    t,
                )
            else:
                # One keyed company has the name, but nothing says it is *the* company of that name
                # (an X account called "Capital"): ask instead of merging.
                self.report.stats["name_only_unsafe"] += 1
                d = Decision(
                    "name_only",
                    kind,
                    "review",
                    [t, *ns],
                    f"name_only_unsafe_target: name-only {', '.join(map(repr, fs))} -> {t.display!r}"
                    f" (no wikidata, no matching domain, {referrers.get(tid, 0)} referrers)",
                )
            d.evidence = [ev]
            decisions.append(d)
        for tid, ns in sorted(structured.items()):
            t = profs[tid]
            why = safe_target(t, label(ns, t.folds()), referrers.get(tid, 0))
            for n in sorted(ns, key=lambda p: p.id):
                if not why:
                    self._left_alone(n, f"keyed match {tid} is not a safe target")
                    continue
                fs = label([n], t.folds())
                # A pair per company, so merging it from the review resolves the item (review_id).
                self.report.stats["name_only_structured"] += 1
                d = Decision(
                    "name_only",
                    kind,
                    "review",
                    [t, n],
                    f"name_only_structured: {n.display!r} has facts from a non-parser source;"
                    f" same name as {t.display!r} ({why})",
                )
                d.evidence = [
                    {
                        "folded": fs,
                        "name_only": [n.id],
                        "structured": True,
                        "safe": why,
                        "referrers": referrers.get(tid, 0),
                    }
                ]
                decisions.append(d)
        for ids, ns in sorted(ambiguous.items()):
            fs = label(ns)
            d = Decision(
                "name_only",
                kind,
                "review",
                [profs[i] for i in ids],
                f"name-only {', '.join(map(repr, fs))}: {len(ids)} keyed companies have that name",
            )
            d.evidence = [{"folded": fs, "name_only": sorted(n.id for n in ns)}]
            decisions.append(d)
        for f, ns in sorted(orphans.items()):
            if len(ns) < 2:
                continue
            if not distinctive(f):  # "ramp", "meta", "base": too generic to merge on, too noisy to review
                self.report.stats["name_only_skipped_short"] += 1
                self.report.skipped_short.append((f, len(ns)))
                continue
            t = min(ns, key=lambda p: (-p.claims, p.created_at, p.id))
            d = Decision("name_only", kind, "merge", ns, f"name-only {f!r}, no keyed company has it", t)
            d.evidence = [{"folded": [f], "name_only": sorted(n.id for n in ns)}]
            decisions.append(d)
        self.report.stats["name_only_groups"] = len(decisions)
        for d in decisions:
            with self.db.view() as conn:
                if d.action == "merge":
                    blocked = self._blocked(conn, [m.id for m in d.members])
                    if blocked:
                        d.action = "review"
                        d.target = None
                        d.reason += "; split/dismissed by an admin"
                        d.evidence += blocked
                if d.action == "review":
                    self._review(conn, d)
            if d.action == "merge":
                self._merge(d, "name_only_merged")
            self._emit(d)

    # ── phase 3: same name + a shared neighbor ──

    def _name_neighbor_phase(self) -> None:
        for kind in self.kinds:
            pairs = self._alike(kind)
            if not pairs:
                continue
            with self.db.view() as conn:
                profs = self._profiles(conn, ids={i for p in pairs for i in p})
                namesakes, population = self._namesakes(conn, kind, profs.values())
            equal, near = _UnionFind(), []
            scores: dict[tuple[str, str], float] = {}
            for (a, b), found in pairs.items():
                if a not in profs or b not in profs:
                    continue
                folds = profs[a].folds() & profs[b].folds() or profs[a].folds() | profs[b].folds()
                others = max((namesakes.get(f, 0) for f in folds), default=0) - (2 if found.same_name else 1)
                scores[(a, b)] = found.score(max(others, 0), population)
                if scores[(a, b)] < MIN_SCORE:
                    continue
                if kind == "company" and not (profs[a].keyed and profs[b].keyed):
                    continue  # name-only companies are phase 2's
                if found.same_name:
                    equal.union(a, b)
                else:
                    near.append([a, b])
            for comp in [*equal.groups(), *near]:
                members = [profs[i] for i in comp]
                inside = [p for p in combinations(sorted(comp), 2) if scores.get(p, 0) >= MIN_SCORE]
                common = sorted(set().union(*(pairs[p].common for p in inside)))
                folds = [m.folds() for m in members]
                folded = sorted(set.intersection(*folds) or set().union(*folds))
                conflicts = strong_conflicts(kind, members)
                score = max(scores[p] for p in inside) * (0.5 if conflicts else 1)
                d = Decision(
                    "name_neighbor",
                    kind,
                    "review",
                    members,
                    f"name+neighbor: {', '.join(repr(f) for f in folded)}; {len(common)} shared neighbor(s)"
                    + "".join(f"; conflicting {c['predicate']}" for c in conflicts),
                    evidence=[
                        {"folded": folded, "shared_neighbors": common[:20], "score": round(score, 2)},
                        *({"conflict": c} for c in conflicts),
                    ],
                )
                self.report.stats["name_neighbor_groups"] += 1
                self._decide(d)

    @staticmethod
    def _namesakes(
        conn: psycopg.Connection, kind: str, profs: Iterable[Profile]
    ) -> tuple[dict[str, int], int]:
        """Folded name -> how many entities have it, and how many entities of the kind there are."""
        spelled: dict[str, str] = {n.lower(): fold_name(n, kind) for p in profs for n in p.names}
        counts: dict[str, int] = defaultdict(int)
        for r in conn.execute(
            """select lower(s.name) as name, count(distinct e.id) as n
                 from search_name s
                 join entity e on e.id = s.entity_id and e.kind = %s and e.merged_into is null
                where lower(s.name) = any(%s::text[]) group by 1""",
            (kind, list(spelled)),
        ).fetchall():
            counts[spelled[r["name"]]] += r["n"]
        population = conn.execute("select count(*) as n from entity where kind = %s", (kind,)).fetchone()
        return counts, population["n"]

    def _alike(self, kind: str) -> dict[tuple[str, str], _Alike]:
        """Pairs of one kind with the same or a similar name and something in common."""
        out: dict[tuple[str, str], _Alike] = {}
        with self.db.view() as conn:
            edges = [
                r["id"]
                for r in conn.execute(
                    "select id from predicate where object_kind is not null and id <> 'follows'"
                ).fetchall()
            ]
            conn.execute("set local jit = off")
            with conn.cursor(name="dedupe_neighbors") as cur:
                cur.itersize = 10_000
                cur.execute(NEIGHBOR_SQL, {"edges": edges, "kind": kind, "hub": MAX_HUB})
                for other, rows in groupby(cur, key=itemgetter("other")):
                    if kind == "person" and other.startswith(PERSON_HUB_PREFIXES):
                        continue
                    self._compare(kind, self._follow(other), list(rows), out)
        return out

    def _compare(
        self, kind: str, other: str, rows: list[dict[str, Any]], out: dict[tuple[str, str], _Alike]
    ) -> None:
        """Adds the pairs among the entities next to ``other``."""
        size = rows[0]["size"]
        same: dict[str, set[str]] = defaultdict(set)  # folded name -> ids
        for r in rows:
            for n in r["names"]:
                if len(f := fold_name(n, kind)) >= MIN_FOLDED_LEN:
                    same[f].add(self._follow(r["me"]))
        groups = [(ids, True) for ids in same.values() if len(ids) > 1]
        if kind == "person" and size <= MAX_NEAR_HUB:
            by_last: dict[str, dict[str, str]] = defaultdict(dict)  # last name -> full name -> folded
            for f in same:
                words = normalize_name(f)
                by_last[words.rpartition(" ")[2]][words] = f
            for full in by_last.values():
                names = sorted(full)
                for i, x in enumerate(names):
                    groups += [
                        (same[full[x]] | same[full[y]], False) for y in names[i + 1 :] if near_names(x, y)
                    ]
        seen: set[tuple[str, str]] = set()
        for ids, same_name in groups:  # equal names first
            for pair in combinations(sorted(ids - {other}), 2):
                if pair in seen:
                    continue
                seen.add(pair)
                found = out.setdefault(pair, _Alike())
                found.same_name = found.same_name or same_name
                found.common[other] = size


# ── command ───────────────────────────────────────────────────────────────


def run_dedupe(
    db: Db,
    *,
    client: Any = None,
    merger: Any = None,
    kinds: Sequence[str] = DEFAULT_KINDS,
    dry_run: bool = False,
    limit: int | None = None,
    out: TextIO | None = None,
) -> Report:
    """A recorded pass: registers the dedupe worker and opens/closes an ``enrich`` run (with the
    writer ``client``); a dry run records nothing."""
    dd = Dedupe(db, merger=merger, kinds=kinds, dry_run=dry_run, limit=limit, out=out)
    if dry_run:
        return dd.run()
    from .identity import WorkerSpec, register

    worker = register(
        client,
        WorkerSpec(
            name=WORKER_NAME,
            kind=WORKER_KIND,
            source=WORKER_SOURCE,
            layers=WORKER_LAYERS,
            config={"kinds": list(dd.kinds)},
            description="Dedupe pass: merges entities that share an identity key (via the admin API), "
            "converges name-only companies, and queues likely duplicates for review",
        ),
    )
    run_id = client.open_run(worker, "enrich")
    log.info("dedupe: running as %s (run %d)", worker, run_id)
    try:
        report = dd.run()
    except BaseException as e:
        try:
            client.update_run(
                run_id, status="failed", stats=dd.report.stats, error=f"{type(e).__name__}: {e}"
            )
        except Exception as e2:  # noqa: BLE001
            log.error("dedupe: could not close run %d: %s", run_id, e2)
        raise
    client.update_run(run_id, status="ok", stats=report.stats)
    report.worker, report.run_id = worker, run_id
    return report


def format_summary(report: Report) -> str:
    lines = ["key groups by predicate (before union):"]
    for pred, by_kind in report.groups_by_predicate.items():
        lines.append(f"  {pred:<9} " + ", ".join(f"{k} {n}" for k, n in by_kind.items()))
    acts: dict[tuple[str, str], int] = defaultdict(int)
    for d in report.decisions:
        acts[(d.phase, d.action)] += 1
    lines.append("decisions: " + ", ".join(f"{p}/{a} {n}" for (p, a), n in sorted(acts.items())))
    if report.skipped_short:
        shown = ", ".join(f"{f!r} x{n}" for f, n in report.skipped_short[:30])
        more = f" (+{len(report.skipped_short) - 30} more)" if len(report.skipped_short) > 30 else ""
        lines.append(
            f"name-only groups left alone (name too short): {len(report.skipped_short)}: {shown}{more}"
        )
    if report.structured_left:
        shown = ", ".join(f"{n!r} ({i})" for i, n, _ in report.structured_left[:30])
        more = f" (+{len(report.structured_left) - 30} more)" if len(report.structured_left) > 30 else ""
        lines.append(
            f"structured name-only companies left alone: {len(report.structured_left)}: {shown}{more}"
        )
    lines.append(("would: " if report.dry_run else "stats: ") + json.dumps(report.stats, sort_keys=True))
    return "\n".join(lines)


def cmd_dedupe(args: argparse.Namespace, settings: Any) -> int:
    from .client import ClaimsClient
    from .config import ConfigError

    kinds = [k.strip() for k in (args.kinds or "").split(",") if k.strip()] or list(DEFAULT_KINDS)
    out = None if args.json else sys.stdout
    with Db(settings.database_url, max_size=2) as db:
        if args.dry_run:
            print(f"dedupe (dry run; nothing is written): kinds {','.join(kinds)}", file=sys.stdout)
            report = run_dedupe(db, kinds=kinds, dry_run=True, limit=args.limit, out=out)
        else:
            api_url, token = settings.require_writer()
            admin = (_env(settings).get("ADMIN_TOKEN") or "").strip()
            if not admin:
                raise ConfigError("ADMIN_TOKEN is required to merge (or use --dry-run)")
            client = ClaimsClient(api_url, token, user_agent=settings.user_agent)
            merger = AdminClient(api_url, admin, user_agent=settings.user_agent)
            try:
                report = run_dedupe(db, client=client, merger=merger, kinds=kinds, limit=args.limit, out=out)
            finally:
                client.close()
                merger.close()
    if args.json:
        print(json.dumps(report.as_dict(), indent=1, default=str))
    else:
        print(format_summary(report))
    return 0


def _env(settings: Any) -> Mapping[str, str]:
    return getattr(settings, "extra", None) or {}


def add_parser(sub: Any) -> None:
    d = sub.add_parser("dedupe", help="merge entities sharing an identity key; queue likely duplicates")
    d.add_argument("--dry-run", action="store_true", help="print groups and decisions; write nothing")
    d.add_argument("--kinds", default=",".join(DEFAULT_KINDS), help="entity kinds (default company,person)")
    d.add_argument("--limit", type=int, help="act on at most N groups (merges or reviews)")
    d.add_argument("--json", action="store_true", help="print the full report as JSON")
    d.set_defaults(func=cmd_dedupe)
