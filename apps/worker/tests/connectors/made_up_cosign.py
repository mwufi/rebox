# ruff: noqa: E501  (invented records and facts read better on one line)
"""A made-up Cosign: invented companies behind the two addresses the connector reads. Tests change
``companies`` as an editor there would."""

from __future__ import annotations

import copy
from typing import Any

import httpx

URL = "https://cosign.example"
ORG = "/profile/native-organization/"


def org(
    id: str, name: str, *, type: str = "company", investors: tuple = (), **details: str
) -> dict[str, Any]:
    slug = name.lower().replace(" ", "-")
    return {
        "organizationIdentityId": id,
        "name": name,
        "handle": slug,
        "type": type,
        "tagline": f"{name} in one line",
        "about": None,
        "websiteUrl": f"https://www.{slug}.example/",
        "xUsername": slug.replace("-", "_")[:15],
        "url": f"{URL}/{slug}",
        "sections": [
            {"title": "Details", "items": [{"key": k.replace("_", " "), "detail": v} for k, v in details.items()]},
            {"title": "Links", "items": [{"key": "li", "name": "LinkedIn", "href": f"https://linkedin.com/company/{slug}"}]},
            {"title": "People", "items": [{"key": "p", "name": "Nobody Invented", "href": "/nobody"}]},
            {"title": "Investors", "items": [{"key": i, "name": n, "href": URL + ORG + i} for i, n in investors]},
        ],
    }  # fmt: skip


def raised(id: str, stage: str, label: str, dollars: int, firms: tuple = (), **more: Any) -> dict[str, Any]:
    return {
        "roundId": id,
        "stage": stage,
        "stageLabel": label,
        "eventKind": "funding_round",
        "eventStatus": "completed",
        "announcedAt": 1772323200000,  # 2026-03-01
        "amount": {"amount": dollars, "currency": "USD"},
        "valuation": None,
        "sourceUrls": [f"https://news.example/{id}"],
        "firms": [{"organizationIdentityId": i, "name": n, "lead": lead} for i, n, lead in firms],
        "founders": [{"name": "Nobody Invented"}],
        "participants": [],
        **more,
    }


def product(id: str, name: str, **more: Any) -> dict[str, Any]:
    return {
        "productIdentityId": id,
        "name": name,
        "description": f"What {name} does",
        "website": f"https://{name.lower()}.example/",
        "parentProduct": None,
        "builtWith": [],
        "contributors": [{"name": "Nobody Invented"}],
        **more,
    }


FERN, GULL = ("orgfern", "Fernhill Partners"), ("orggull", "Gullwing Capital")

WORLD: dict[str, dict[str, Any]] = {
    "/fernhill-partners": {"profile": org(*FERN, type="investment_firm", Founded="2011")},
    "/gullwing-capital": {"profile": org(*GULL, type="investment_firm")},
    "/tallow-robotics": {
        "profile": org(
            "orgtallow", "Tallow Robotics", investors=(FERN, GULL), Founded="March 2021",
            Headquarters="Chicago, IL", Company_size="11-50", Industry="Robotics",
        ),
        "rounds": [
            raised("rndtallowa", "series_a", "Series A", 18_000_000, ((*FERN, True), (*GULL, False)),
                   valuation={"amount": 90_000_000, "basis": "post", "currency": "USD"}),
            raised("rndtallows", "seed", "Seed", 3_000_000, ((*FERN, False),),
                   valuation={"amount": 12_000_000, "basis": "unspecified", "currency": "USD"}),
        ],
        "products": [
            product("prdarm", "Tallowarm", builtWith=[{"productIdentityId": "prdwick", "name": "Wickdb"}]),
        ],
    },
    "/wick-data": {
        "profile": org("orgwick", "Wick Data", investors=(GULL,), Headquarters="Nowhere-on-Sea"),
        "rounds": [
            raised("rndwick", "tender", "Tender", 5_000_000, amount={"amount": 5_000_000, "currency": "EUR"}),
            raised("rndwickoff", "seed", "Seed", 1_000_000, eventStatus="cancelled"),
        ],
        "products": [
            product("prdwick", "Wickdb"),
            product("prdcloud", "Wickcloud", parentProduct={"productIdentityId": "prdwick", "name": "Wickdb"}),
        ],
    },
}  # fmt: skip


class MadeUpCosign:
    def __init__(self) -> None:
        self.companies = copy.deepcopy(WORLD)
        self.updated = dict.fromkeys(self.companies, 1)
        self.hidden: set[str] = set()  # left out of the directory by mistake; the page is there
        self.read: list[str] = []

    def edit(self, path: str) -> dict[str, Any]:
        self.updated[path] += 1
        return self.companies[path]

    def remove(self, path: str) -> None:
        del self.companies[path], self.updated[path]

    @property
    def transport(self) -> httpx.MockTransport:
        return httpx.MockTransport(self.answer)

    def answer(self, request: httpx.Request) -> httpx.Response:
        q = request.url.params
        if request.url.path == "/api/v1/directory/companies":
            # Pages of two, the first of them empty: a page is not the last for being empty.
            paths = [p for p in self.companies if p not in self.hidden]
            at = int(q.get("cursor", "-2"))
            page = paths[at : at + 2] if at >= 0 else []
            items = [
                {"path": p, "name": self.companies[p]["profile"]["name"], "updatedAt": self.updated[p]}
                for p in page
            ]
            return httpx.Response(
                200, json={"items": items, "nextCursor": str(at + 2) if at + 2 < len(paths) else None}
            )
        if request.url.path == "/api/v1/companies":
            self.read.append(q["path"])
            found = self.companies.get(q["path"])
            return (
                httpx.Response(200, json=found) if found else httpx.Response(404, json={"error": "not_found"})
            )
        return httpx.Response(500)
