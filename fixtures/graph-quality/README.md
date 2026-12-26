# Can the graph be trusted?

Made-up people, companies, books and recipes, with the right answers written by hand. The tests of the API and the worker play them, so CI fails when an answer gets worse. [REPORT.md](REPORT.md) has the latest numbers.

| File | Scenarios | Played by |
| --- | --- | --- |
| `identity-records.json` | Who is who, in records from several sources | `apps/worker/tests/test_graph_quality.py` |
| `identity.json` | Who is who, when people are added by hand | `apps/api/test/graph-quality.test.ts` |
| `time.json` | Returns, late reports, former jobs without dates | the same |
| `evidence.json`, `freshness.json` | Which source says what, and when it was last checked | the same |
| `access.json` | What a visitor, a member, another editor, an app key and somebody who lost access can find out | the same |
| `queries.json` | Books, sourcing, joined entries and recipes | the same |
| `copies.json` | A public graph and the copy a firm keeps, with private facts on top | the same, with two servers |

## Run it

With the test Postgres of [CONTRACTS.md §10](../../docs/CONTRACTS.md), from the root of the repository. The tests recreate their databases, so never point `PG_ADMIN_URL` at a real graph.

```sh
export GRAPH_QUALITY_OUT=/tmp/graph-quality
pnpm --filter @rebox/api exec vitest run test/graph-quality.test.ts
(cd apps/worker && uv run pytest -q tests/test_graph_quality.py)
node fixtures/graph-quality/report.mjs $GRAPH_QUALITY_OUT > fixtures/graph-quality/REPORT.md
```

Add `-t time-05` to the first or `-k identity-02` to the second for one scenario. `report.mjs <folder> --sign-off` exits with 1 while there is a wrong merge, an invented departure or a leak.

## How a scenario is played

Its inputs go in as written and then twice more, and the questions follow. Then the same from nothing with the inputs reversed. The worker also gets the records in one batch and one by one. An expectation has to hold in every play.

- `entries` get ids of their own in each play. `$ana` is the id of `ana`, `{mara}` an account's id and `{run}` a word that is new in each play. `save` keeps something from an answer under a name.
- A step states facts (`by` a bot, or `by: "@mara"` in `me` or `team`), sends a request (`as` one or more callers; `""` is a visitor), or does one of `compare`, `source` (a page was read), `replay`, `settle` (the copy has caught up) and `minute` (a minute passes).
- `check` looks at the answer: `is`, `set` (in any order), `count`, `shows`, `hides`, `earlier`. `measures` says which number of the report a failure belongs to.
- `truth` is `same`, `different` or `unknown`. What nobody could tell is reported apart and is never a failure.

## When one fails

Fix the graph, not the expectation. If it cannot be fixed now, put exactly what fails in `known-failures.json` with where it comes from. CI then stays green while it fails in that way, and asks for the entry to be removed once it is fixed. Change an expectation only when the scenario's `why` is wrong.

Everything here is invented. Do not add real people, exports or messages.
