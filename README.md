# Rebox

A programmable knowledge graph. Explore people, companies and investments, or connect books and poems through their authors and themes. The same queries work with your own vocabulary.

Open **Explore** to run a search, inspect its evidence and edit the query as JSON. [Try six graph operations](docs/GRAPH.md) from the browser, HTTP or an assistant. Ask an assistant to "show me views for these questions" and it [makes a page](docs/GRAPH.md#views-from-questions) that answers them and stays up to date.

## How it fits together

```
 spiders / connectors ─► raw store ─► extract ─► resolve ─► POST /internal/claims ─► Postgres ─► read API + explorer
 (X following, Exa,       (files/S3,   (pure)     (hard keys,        (api: the one         (claims,      (api + web,
  Wikidata, HN, GitHub)    replayable)            fuzzy, name,        write path)           change feed)  Grafana)
          │                    ▲                   mint)
          ▼                    │
 frontier (who to fetch next)  └── parsers (Haiku reads bios/posts/articles; model output is stored raw,
                                    so replay never calls the model) ─► evidence-backed claims

 maintenance: dedupe (merge shared keys, review lookalikes) · wiki generation · coverage checks · export/import
```

- **Four concepts:** entity, claim, layer, predicate. See `docs/CONTRACTS.md`.
- **Every fact is a claim in a layer, written by a worker in a run.** Public layers are `public/<source>`. Personal and team layers keep private facts separate. Workers (`dbooth-spider-465908`, `xbio-parser-229837`, …) have trust; the fold picks a winner by scope, then trust, then recency.
- **Two services:** `api` (TypeScript: read API, claims writer, explorer, wikis) and `worker` (Python: connectors, parsers, resolver, jobs, maintenance commands), plus Postgres, a raw store and Grafana.

## Layout

| Path | What |
| --- | --- |
| `apps/api` | Hono API: `/v0/*` reads, timelines, wikis, `/internal/*` writes and runs, admin merge/split/workers; serves the explorer |
| `apps/web` | Explorer UI (React + Vite): search, entity pages with timeline + wiki + provenance, graph, query, review, workers; connects to any number of Rebox servers and keeps your own lists across them |
| `apps/client` | `rebox-client`: runs on your own computer and keeps a server up to date with your agent sessions ([docs](docs/CLIENT.md)) |
| `apps/worker` | Connectors, spiders, parsers, raw store, resolver, job queue, CLI `rebox-worker` |
| `config/` | `seeds.yaml` (who the spiders start from, Exa queries), `trust.yaml` (trust per source) |
| `contracts/` | Cases both services must agree on (normalizers) |
| `db/` | SQL migrations, seed vocabulary, `migrate.sh` |
| `rebox`, `install.sh`, `deploy/` | Running a server for real: install, backup, restore, upgrade |
| `infra/` | Dockerfiles, Grafana provisioning, Terraform for AWS |
| `fixtures/` | Recorded raw records and sample lists for offline runs and tests |
| `docs/` | Contracts, runbooks, slice specs |

## Run your own

```bash
curl -fsSL https://raw.githubusercontent.com/mwufi/rebox/main/install.sh | sh
```

One command and one link: the server starts with its own passwords and prints a link that makes you the owner. Backups, HTTPS, upgrades and moving to another machine are in `docs/SELF_HOSTING.md`.

## Local development

Requires Docker (or a local Postgres 16), Node 22 + pnpm, Python 3.13 + uv.

```bash
cp .env.example .env   # add API keys to turn on live connectors/parsers (all optional)
make up          # Postgres in Docker on :54329
make migrate     # schema + vocabulary + app role
make api         # http://localhost:3000 (explorer at /)
make worker      # processes queued jobs
make sync SOURCE=hn     # run one connector now
make test        # all test suites
```

Or the whole development stack: `docker compose up --build` (API + explorer on :3000, Grafana on :3001).

## Worker commands you'll use

```bash
rebox-worker sync x_spider          # crawl X following lists from config/seeds.yaml (budget-guarded)
rebox-worker sync x_parse           # Haiku reads new bios -> roles, companies, locations (with quotes)
rebox-worker replay <source>        # re-extract from the raw store (no network, no model calls)
rebox-worker dedupe --dry-run       # merge entities that share a key; review lookalikes
rebox-worker coverage list.csv      # how much of a list Rebox knows (docs/COVERAGE.md)
rebox-worker export / import        # move layers between instances (docs/MERGE.md)
rebox-worker raw reindex <source>   # repair the raw index after a crashed run
rebox-worker workers list           # who wrote what
```

## Docs

| Doc | What |
| --- | --- |
| `docs/CONTRACTS.md` | The data model, ids, normalizers, APIs, workers, provenance — the source of truth |
| `docs/PROTOCOL.md` | Keep a graph up to date from your own program, and follow it live |
| `docs/SCALE.md` | Read times on a million people, and how to measure them |
| `docs/STATUS.md` | What's built, what's live, known gaps, what's next |
| `docs/SOURCES.md` | Each source: what it fetches, cost, terms |
| `docs/PARSING.md` | The Haiku parsers: prompts, guards, eval numbers |
| `docs/DEDUPE.md` | What gets merged automatically vs reviewed, and how to undo |
| `docs/MERGE.md` | Export a graph and import it into another instance |
| `docs/COVERAGE.md` | Check a list against the graph |
| `docs/SELF_HOSTING.md` | Install, back up, restore and upgrade your own server |
| `docs/CLIENT.md` | Put your Claude Code and Codex sessions in a graph, for yourself or your team |
| `docs/SOC2.md` | What Rebox does for a SOC 2 audit, and what the firm does itself |
| `docs/ACCEPTANCE.md` | Whether an owner can set up a graph without code: verdict, gaps, release checklist |
| `docs/RELEASING.md` | Publish a version that `./rebox upgrade` installs |
| `docs/UPGRADE_REHEARSAL.md` | What an upgrade and a rollback did on a test server, and the checklist for a real one |
| `docs/RUNBOOK.md` | Operating the stack (and AWS, when we get there) |
| `docs/specs/` | The slice specs the system was built from |

## Licence

The code is under the [Apache License 2.0](LICENSE). It does not cover the data in a graph: each graph states its own licence, and `docs/SOURCES.md` lists the terms of each source.
