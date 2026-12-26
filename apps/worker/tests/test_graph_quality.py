"""fixtures/graph-quality/identity-records.json: does the worker know who is who?

Each scenario is played from nothing in two orders, with the records in one batch and one by one, and
replayed twice each time. The right answers are in the fixtures, written by hand. A failure on record
in ``known-failures.json`` passes only while it fails in exactly that way.
"""

from __future__ import annotations

import json
import os
import subprocess
from collections.abc import Iterator
from pathlib import Path

import psycopg
import pytest

from rebox_worker.connectors.example import Example
from rebox_worker.models import CursorUpdate, RawRecord
from rebox_worker.pipeline import run_replay, run_sync

REPO = Path(__file__).resolve().parents[3]
FOLDER = REPO / "fixtures" / "graph-quality"
SCENARIOS = json.loads((FOLDER / "identity-records.json").read_text())["scenarios"]
KNOWN = json.loads((FOLDER / "known-failures.json").read_text())
PLAYS = [(order, batches) for order in ("as written", "reversed") for batches in ("one batch", "one by one")]


@pytest.fixture(scope="module")
def quality_urls() -> tuple[str, str]:
    """A database of its own: these scenarios have authors too, and the shared one has only people."""
    name = os.environ.get("S2_TEST_DB", "s2_pytest") + "_quality"
    out = subprocess.run(
        [str(REPO / "scripts" / "test-db.sh"), name], check=True, capture_output=True, text=True
    ).stdout.split()
    with psycopg.connect(out[0], autocommit=True) as conn:
        conn.execute((REPO / "db" / "templates" / "books.sql").read_text())
    return out[0], out[1]


@pytest.fixture(scope="module")
def owner_url(quality_urls: tuple[str, str]) -> str:
    return quality_urls[0]


@pytest.fixture(scope="module")
def app_url(quality_urls: tuple[str, str]) -> str:
    return quality_urls[1]


class Records(Example):
    """The records of one source, in the shape of the example connector."""

    def __init__(self, scenario: dict, records: list[dict]):
        self.name = records[0]["source"]
        self.layer = scenario.get("layer", f"public/{self.name}")
        self.records = records

    def fetch(self, ctx, cursor):
        for r in self.records:
            payload = {k: v for k, v in r.items() if k not in ("label", "source")}
            yield RawRecord.new(self.name, r["label"], payload)
        yield CursorUpdate(cursor={"last": self.records[-1]["label"]})


def batches_of(scenario: dict, records: list[dict], how: str) -> list[Records]:
    """One source can deliver several records at once. The pipeline never mixes sources in a batch,
    so to test one batch all the records come from the first record's source."""
    if how == "one batch":
        return [Records(scenario, [{**r, "source": records[0]["source"]} for r in records])]
    return [Records(scenario, [r]) for r in records]


def who_is(owner: psycopg.Connection, label: str) -> str | None:
    """The entry that the record's name was written to, or None when it was held for review."""
    rows = owner.execute(
        """select distinct coalesce(m.root, c.subject) as id from claim c
             left join entity_merge m on m.member = c.subject
            where c.predicate = 'name' and not c.retract and c.source_ref like '%%:' || %s || ':name'""",
        (label,),
    ).fetchall()
    assert len(rows) <= 1, f"{label} was written to {rows}"
    return rows[0]["id"] if rows else None


def play(scenario: dict, order: str, how: str, deps, owner) -> dict:
    records = scenario["records"] if order == "as written" else scenario["records"][::-1]
    sources = batches_of(scenario, records, how)
    for source in sources:
        run_sync(source, deps)
    labels = [r["label"] for r in records]
    before = {label: who_is(owner, label) for label in labels}
    for _ in range(2):
        for source in sources:
            run_replay(source, deps)

    entries = {label: who_is(owner, label) for label in labels}
    outcomes, unknowns = [], []
    # A replay may settle what was held. It may not move what was written.
    for label in labels:
        if before[label] is not None:
            outcomes.append(
                {"key": f"{label} stays", "measure": None, "held": entries[label] == before[label]}
            )
    for p in scenario["pairs"]:
        a, b = entries[p["a"]], entries[p["b"]]
        saw = "asked" if a is None or b is None else "joined" if a == b else "apart"
        key = f"{p['a']} + {p['b']}"
        if p["truth"] == "unknown":
            unknowns.append({"question": f"Is {key} one?", "answer": saw})
            continue
        same = p["truth"] == "same"
        held = None if saw == "asked" else (saw == "joined") == same
        measure = "missed_match" if same else "false_merge"
        outcomes.append({"key": key, "measure": measure, "held": held, "saw": saw})
    # Without identifiers a name decides nothing. Not a false merge, since they may be one person.
    if all(not r.get("identity") for r in records):
        outcomes.append(
            {"key": "no guess", "measure": None, "held": len(set(entries.values())) == len(labels)}
        )
    wanted = scenario.get("held_when_last")
    if wanted and labels[-1] == wanted["label"]:
        reviews = owner.execute("select entity_ids from review_item where status = 'open'").fetchall()
        pair = sorted(str(entries[x]) for x in wanted["review_of"])
        outcomes.append(
            {
                "key": f"{wanted['label']} is held for review",
                "measure": "false_merge",
                "held": entries[wanted["label"]] is None and [r["entity_ids"] for r in reviews] == [pair],
            }
        )
    asked = sum(v is None for v in entries.values())
    return {
        "order": f"{order}, {how}",
        "outcomes": outcomes,
        "unknowns": unknowns,
        "records": len(labels),
        "asked": asked,
    }


@pytest.fixture(scope="module")
def results() -> Iterator[list[dict]]:
    out: list[dict] = []
    yield out
    if folder := os.environ.get("GRAPH_QUALITY_OUT"):
        os.makedirs(folder, exist_ok=True)
        with open(os.path.join(folder, "worker.json"), "w") as f:
            json.dump({"results": out}, f, indent=1)


def start_over(owner: psycopg.Connection, layer: str | None) -> None:
    """Empties the graph between plays, as ``clean`` does between tests."""
    owner.execute(
        "truncate claim, entity, change, job, connector_state, raw_record, resolution_log, review_item,"
        " merge_log, run, worker restart identity cascade"
    )
    if layer:  # only public layers are made by the first write
        owner.execute(
            "insert into layer (id, scope, source) values (%s, %s, %s) on conflict do nothing",
            (layer, *layer.split("/")),
        )


@pytest.mark.parametrize("scenario", SCENARIOS, ids=lambda s: s["id"])
def test_scenario(scenario, deps, owner, results):
    plays = []
    for order, how in PLAYS:
        start_over(owner, scenario.get("layer"))
        plays.append(play(scenario, order, how, deps, owner))
    failed = sorted({o["key"] for p in plays for o in p["outcomes"] if o["held"] is False})
    results.append({k: scenario[k] for k in ("id", "category", "title")} | {"failed": failed, "plays": plays})
    wrong = [(p["order"], [o for o in p["outcomes"] if o["held"] is False]) for p in plays]
    assert failed == KNOWN.get(scenario["id"], {}).get("fails", []), f"{scenario['why']}\n{wrong}"
