"""Cosign (``public/cosign``): companies and investment firms, their funding rounds and products.

Off until ``COSIGN_URL`` names a server to read, and it refuses cosign.co: Cosign's terms do not allow
programs without written permission. So far it has only read the made-up companies of its tests.

What it reads
    ``GET /api/v1/directory/companies?limit=&cursor=`` -> ``{items: [{path, name, updatedAt}],
    nextCursor}``: every public profile, in pages, until ``nextCursor`` is null.
    ``GET /api/v1/companies?path=<path>`` -> ``{profile, rounds, products}``: one of them. This address
    is a placeholder; how Cosign would hand over whole records has to be agreed with it. ``Reader`` is
    the only place that knows.

fetch
    1. Read the whole directory. Read a profile when it is new, when ``updatedAt`` differs from last
       time, or when its last check is older than ``REBOX_REFRESH_DAYS``.
    2. A profile the directory does not list any more has to be missing again ``GONE_AFTER`` later, and
       its own page has to be gone too, before ``Gone`` withdraws it.
    One RawRecord per company (``external_id = company:<id>``), with the fields below and nothing else.
    Cursor = ``{known: {path: {id, updated, missed?}}}``.

extract (pure)
    company  identity ``cosign_id`` (+ ``domain``, ``x_handle``, ``linkedin``); ``name``,
             ``company_type``, ``description``, ``website``, ``founded_year``, ``company_size``,
             ``industry``; ``based_in`` a city that ``places`` knows.
    round    identity ``cosign_id``; ``name``, ``stage``, ``amount`` and ``valuation`` in US dollars,
             ``valuation_basis``, ``post_money`` when that is what it is, ``announced``; company
             ``raised`` round, firm ``led`` / ``took_part_in`` round.
    product  identity ``cosign_id``; ``name``, ``description``, ``website``; company ``makes`` product,
             product ``part_of_product`` / ``built_with`` product.
    edge     investor ``invested_in`` company.
    People are left out, and so are pictures, posts and votes.

source_ref: ``cosign:company:<id>:...``. It begins with the record that says it, also for the name of
another company, so that a record can go without taking along what a second one says.
"""

from __future__ import annotations

import re
import time
from collections.abc import Callable, Iterator, Mapping
from datetime import UTC, datetime, timedelta
from typing import Any
from urllib.parse import urlsplit

import httpx

from ..freshness import Rechecks, refresh_days
from ..models import ClaimInput, CursorUpdate, EntityRef, Evidence, Gone, RawRecord
from ..parsers.places import canonical_city
from .base import Ctx
from .github import failure_of
from .hn import HttpGiveUp, get_json, host_of, site_domain

URL_ENV = "COSIGN_URL"
PAGE = 60
SAVE_EVERY = 50  # records between two saved cursors
MIN_INTERVAL_S = 1.0
GONE_AFTER = timedelta(hours=12)  # so that a second read is another night's, not a retry
MAX_EVIDENCE = 5

STAGES = {
    "pre_seed": "Pre-seed", "seed": "Seed", "series_a": "Series A", "series_b": "Series B",
    "series_c": "Series C", "series_d_plus": "Series D or later", "growth": "Growth", "debt": "Debt",
    "secondary": "Secondary", "tender": "Tender offer", "other": "Other",
}  # fmt: skip
BASES = {"pre": "Pre-money", "post": "Post-money", "unspecified": "Not stated"}
TYPES = {"company": "Company", "investment_firm": "Investment firm"}

_ORG_HREF = re.compile(r"/profile/native-organization/([A-Za-z0-9]+)$")
_YEAR = re.compile(r"\b(1[89]\d\d|20\d\d)\b")
_HANDLE = re.compile(r"[A-Za-z0-9_]{1,15}")


class Reader:
    """The addresses of a Cosign, and what they answer."""

    def __init__(self, base: str, get: Callable[..., Any]) -> None:
        self.base = base
        self._get = get

    def directory(self) -> Iterator[dict[str, Any]]:
        cursor: str | None = None
        while True:
            params = {"limit": str(PAGE), **({"cursor": cursor} if cursor else {})}
            page = self._get(f"{self.base}/api/v1/directory/companies", params=params)
            yield from page["items"]
            before, cursor = cursor, page["nextCursor"]
            if cursor is None:  # a page can be empty and not be the last
                return
            if cursor == before:
                raise RuntimeError("cosign: the directory does not get to its end")

    def company(self, path: str) -> dict[str, Any] | None:
        """One profile with its rounds and products; None when there is none (any more)."""
        try:
            return self._get(f"{self.base}/api/v1/companies", params={"path": path})
        except httpx.HTTPStatusError as e:
            if e.response.status_code in (404, 410):
                return None
            raise


class Cosign:
    name = "cosign"
    layer = "public/cosign"
    interval_s = 86400
    withdraws = True

    def __init__(
        self,
        *,
        transport: httpx.BaseTransport | None = None,
        sleep: Callable[[float], None] = time.sleep,
        min_interval_s: float = MIN_INTERVAL_S,
    ) -> None:
        self.transport = transport
        self.sleep = sleep
        self.min_interval_s = min_interval_s

    def enabled(self, ctx: Ctx) -> bool:
        return bool((ctx.env.get(URL_ENV) or "").strip())

    def recheck_days(self, ctx: Ctx) -> int:
        return refresh_days(ctx)

    # ── fetch: the only part that does I/O ──
    def fetch(self, ctx: Ctx, cursor: dict | None) -> Iterator[RawRecord | CursorUpdate | Gone]:
        base = base_url(ctx.env)
        known: dict[str, dict[str, Any]] = {
            k: dict(v) for k, v in ((cursor or {}).get("known") or {}).items()
        }
        with ctx.http(transport=self.transport) as client, Rechecks(ctx, self.name) as checks:

            def get(url: str, params: dict[str, str]) -> Any:
                ctx.add_usage(requests=1)
                return get_json(
                    client,
                    url,
                    params=params,
                    log=ctx.log,
                    sleep=self.sleep,
                    min_interval_s=self.min_interval_s,
                )

            reader = Reader(base, get)
            listed = {i["path"]: i.get("updatedAt") for i in reader.directory()}
            todo = [p for p in sorted(listed) if p not in known or known[p]["updated"] != listed[p]]
            if ctx.limit is None:
                paths = {external_id(k["id"]): p for p, k in known.items() if p in listed}
                changed = {external_id(known[p]["id"]) for p in todo if p in known}
                for due in checks.reserve(skip=changed):
                    if due in paths:
                        todo.append(paths[due])
            ctx.log.info("cosign: %d profiles listed, %d to read", len(listed), len(todo))
            for n, path in enumerate(todo[: ctx.limit], 1):
                try:
                    answer = reader.company(path)
                except (httpx.HTTPError, HttpGiveUp) as e:
                    if path in known:
                        checks.tried(external_id(known[path]["id"]), failure_of(e))
                    raise
                if answer is None:  # listed a moment ago: the next directory will tell
                    ctx.add_usage(missing_profiles=1)
                    if path in known:
                        checks.tried(external_id(known[path]["id"]), "missing")
                    continue
                payload = keep(answer)
                org = payload["profile"]["id"]
                yield RawRecord.new(
                    self.name, external_id(org), payload, url=base + path, fetched_at=ctx.clock()
                )
                checks.tried(external_id(org))
                known[path] = {"id": org, "updated": listed[path]}
                if n % SAVE_EVERY == 0:
                    yield CursorUpdate(cursor={"known": known})
            if ctx.limit is None:
                yield from self._missing(ctx, reader, listed, known)
        yield CursorUpdate(cursor={"known": known})

    def _missing(
        self, ctx: Ctx, reader: Reader, listed: Mapping[str, Any], known: dict[str, dict[str, Any]]
    ) -> Iterator[Gone]:
        now = ctx.clock()
        here = {k["id"] for p, k in known.items() if p in listed}
        for path in sorted(known):
            entry = known[path]
            if path in listed:
                entry.pop("missed", None)
            elif entry["id"] in here:  # the same company at another address
                del known[path]
            elif "missed" not in entry:
                entry["missed"] = now.isoformat()
            elif now - datetime.fromisoformat(entry["missed"]) >= GONE_AFTER and reader.company(path) is None:
                del known[path]
                ctx.add_usage(gone=1)
                yield Gone(external_id=external_id(entry["id"]))

    # ── extract: pure ──
    def extract(self, rec: RawRecord) -> list[ClaimInput]:
        p: dict[str, Any] = rec.payload["profile"]
        base = f"{self.name}:{external_id(p['id'])}"
        page = [Evidence(url=rec.url)] if rec.url else []
        out: list[ClaimInput] = []

        def add(subject: EntityRef, predicate: str, ref: str, *, evidence: Any = None, **kw: Any) -> None:
            if kw.get("value") is None and "object" not in kw:
                return
            out.append(
                ClaimInput(
                    subject=subject,
                    predicate=predicate,
                    source_ref=f"{base}:{ref}",
                    evidence=evidence or page or None,
                    **kw,
                )
            )

        def named(kind: str, thing: Mapping[str, Any]) -> EntityRef:
            """Another company or product, which this record knows by id and name."""
            ref = EntityRef(kind=kind, identity={"cosign_id": thing["id"]}, name=thing["name"])
            add(ref, "name", f"{kind}:{thing['id']}:name", value=thing["name"])
            add(ref, "cosign_id", f"{kind}:{thing['id']}:cosign_id", value=thing["id"])
            return ref

        site = _site(p.get("website"))
        domain = site_domain(site) if site else None
        handle, linkedin = _handle(p.get("x")), _linkedin(p.get("links"))
        identity = {"cosign_id": p["id"], "domain": domain, "x_handle": handle, "linkedin": linkedin}
        company = EntityRef(kind="company", identity=identity, name=p["name"])
        for predicate, value in {
            "name": p["name"],
            "cosign_id": p["id"],
            "company_type": TYPES.get(p.get("type") or ""),
            "description": p.get("about") or p.get("tagline"),
            "founded_year": _year(p.get("founded")),
            "company_size": p.get("size"),
        }.items():
            add(company, predicate, predicate, value=value)
        for predicate, value in {
            "website": site,
            "domain": domain,
            "x_handle": handle,
            "linkedin": linkedin,
            "industry": p.get("industry"),
        }.items():
            add(company, predicate, f"{predicate}:{value}", value=value)
        if city := canonical_city(p.get("headquarters") or ""):
            place = EntityRef(kind="place", identity={"wikidata": city[1]}, name=city[0])
            add(place, "name", f"place:{city[1]}:name", value=city[0])
            add(place, "wikidata", f"place:{city[1]}:wikidata", value=city[1])
            add(company, "based_in", f"based_in:{city[1]}", object=place)
        for investor in p.get("investors") or []:
            if investor["id"] != p["id"]:
                firm = named("company", investor)
                add(firm, "invested_in", f"investor:{investor['id']}", object=company)

        for r in rec.payload["rounds"]:
            stage = "IPO" if r.get("kind") == "ipo" else STAGES.get(r.get("stage") or "")
            on = (
                datetime.fromtimestamp(r["announced"] / 1000, UTC).date().isoformat()
                if r.get("announced")
                else None
            )
            proof = [*page, *(Evidence(url=u) for u in r.get("sources") or [])][:MAX_EVIDENCE]
            name = f"{p['name']} {r.get('label') or stage or 'round'}"
            this = EntityRef(kind="round", identity={"cosign_id": r["id"]}, name=name)
            amount, valuation = _dollars(r.get("amount")), _dollars(r.get("valuation"))
            basis = BASES.get((r.get("valuation") or {}).get("basis") or "", "Not stated")
            for predicate, value in {
                "name": name,
                "cosign_id": r["id"],
                "stage": stage,
                "amount": amount,
                "valuation": valuation,
                "valuation_basis": basis if valuation else None,
                "post_money": valuation if basis == "Post-money" else None,
                "announced": on,
            }.items():
                add(this, predicate, f"round:{r['id']}:{predicate}", value=value, evidence=proof)
            add(company, "raised", f"round:{r['id']}:raised", object=this, valid_from=on, evidence=proof)
            for f in r.get("firms") or []:
                how = "led" if f.get("lead") else "took_part_in"
                add(named("company", f), how, f"round:{r['id']}:{how}:{f['id']}", object=this, valid_from=on,
                    evidence=proof)  # fmt: skip

        for x in rec.payload["products"]:
            product = named("product", x)
            add(product, "description", f"product:{x['id']}:description", value=x.get("description"))
            website = _site(x.get("website"))
            add(product, "website", f"product:{x['id']}:website:{website}", value=website)
            add(company, "makes", f"product:{x['id']}:made", object=product)
            if parent := x.get("parent"):
                add(
                    product,
                    "part_of_product",
                    f"product:{x['id']}:part_of:{parent['id']}",
                    object=named("product", parent),
                )
            for tool in x.get("built_with") or []:
                add(
                    product,
                    "built_with",
                    f"product:{x['id']}:built_with:{tool['id']}",
                    object=named("product", tool),
                )
        return list({c.source_ref: c for c in out}.values())


# ── what is kept of an answer ─────────────────────────────────────────────


def external_id(org: str) -> str:
    return f"company:{org}"


def base_url(env: Mapping[str, str]) -> str:
    url = (env.get(URL_ENV) or "").strip().rstrip("/")
    if not url:
        raise RuntimeError(f"cosign connector is disabled: set {URL_ENV}")
    host = urlsplit(url).hostname or ""
    if host == "cosign.co" or host.endswith(".cosign.co"):
        raise RuntimeError("cosign.co may not be read by a program without written permission from Cosign")
    return url


def keep(answer: Mapping[str, Any]) -> dict[str, Any]:
    """The fields that ``extract`` uses. The rest is not stored, whatever a later version sends."""
    p = answer["profile"]
    sections = {s["title"]: s.get("items") or [] for s in p.get("sections") or []}
    details = {i["key"]: _text(i.get("detail")) for i in sections.get("Details", [])}
    investors = []
    for i in sections.get("Investors", []):
        m = _ORG_HREF.search(i.get("href") or "")
        if m and _text(i.get("name")):
            investors.append({"id": m.group(1), "name": _text(i["name"])})
    profile = {
        "id": p["organizationIdentityId"],
        "name": _text(p["name"]),
        "type": p.get("type"),
        "tagline": _text(p.get("tagline")),
        "about": _text(p.get("about")),
        "website": p.get("websiteUrl"),
        "x": p.get("xUsername"),
        "links": [i["href"] for i in sections.get("Links", []) if i.get("href")],
        "founded": details.get("Founded"),
        "headquarters": details.get("Headquarters"),
        "size": details.get("Company size"),
        "industry": details.get("Industry"),
        "investors": sorted(investors, key=lambda i: i["id"]),
    }
    rounds = [
        {
            "id": r["roundId"],
            "kind": r.get("eventKind"),
            "stage": r.get("stage"),
            "label": _text(r.get("stageLabel")),
            "announced": r.get("announcedAt"),
            "amount": r.get("amount"),
            "valuation": r.get("valuation"),
            "sources": [u for u in r.get("sourceUrls") or [] if re.match(r"https?://", u)],
            "firms": [
                {"id": f["organizationIdentityId"], "name": _text(f["name"]), "lead": bool(f.get("lead"))}
                for f in r.get("firms") or []
            ],
        }
        for r in answer.get("rounds") or []
        if r.get("eventStatus") != "cancelled"
    ]
    products = [
        {
            **_product(x),
            "description": _text(x.get("description")),
            "website": x.get("website"),
            "parent": _product(x["parentProduct"]) if x.get("parentProduct") else None,
            "built_with": [_product(t) for t in x.get("builtWith") or []],
        }
        for x in answer.get("products") or []
    ]
    return {"profile": profile, "rounds": rounds, "products": products}


def _product(x: Mapping[str, Any]) -> dict[str, Any]:
    return {"id": x["productIdentityId"], "name": _text(x["name"])}


def _text(v: object) -> str | None:
    return (" ".join(v.split()) or None) if isinstance(v, str) else None


def _site(v: object) -> str | None:
    return v if isinstance(v, str) and re.match(r"https?://[^\s/]+\.[^\s/]+", v) else None


def _handle(v: object) -> str | None:
    s = v.lstrip("@") if isinstance(v, str) else ""
    return s if _HANDLE.fullmatch(s) else None


def _linkedin(links: object) -> str | None:
    urls = links if isinstance(links, list) else []
    return next((u for u in urls if host_of(u) == "linkedin.com" and "/company/" in u), None)


def _year(v: object) -> int | None:
    m = _YEAR.search(v) if isinstance(v, str) else None
    return int(m.group(1)) if m else None


def _dollars(money: Mapping[str, Any] | None) -> float | int | None:
    """The field is in US dollars, so what was said in another currency is left out."""
    return money["amount"] if money and money.get("currency") == "USD" else None
