# Read times on a large graph

Targets, as the 95th percentile on the server, for one million people, ten million links and 100,000 merged duplicates:

| Page | Target |
| --- | ---: |
| an entry, its links, its timeline | 100 ms |
| search | 150 ms |
| a page of a table: 50 rows, three columns, a count | 200 ms |
| a pipeline board of 500 cards | 200 ms |

## Measure it

Two scripts in `apps/api/scripts`. The first fills an **empty** database with made-up people and refuses any other. The second reads it through the API's own code, as a visitor and as an Editor whose Team has 10,000 private contacts, and exits 1 when a page is over its target.

```sh
createdb -T template0 -E UTF8 rebox_scale
export OWNER_DATABASE_URL=postgres://postgres@localhost/rebox_scale
DATABASE_URL=$OWNER_DATABASE_URL db/migrate.sh
export DATABASE_URL=postgres://rebox_app:PASSWORD@localhost/rebox_scale

pnpm --filter @rebox/api scale:graph                   # prints SCALE_EDITOR_TOKEN=...
SCALE_EDITOR_TOKEN=... pnpm --filter @rebox/api scale  # --only table, --n 15
```

A million people take about 15 minutes and 16 GB of disk. `scale:graph --people 20000` takes well under a minute, and is enough to see whether a change made something slow.

Run `scale` before and after a change to `fold.ts`, `query*.ts`, `views.ts`, the search route or a policy. When a page gets slower than its size explains, look at the plan: CONTRACTS §2a lists what usually goes wrong under row security.

## Results

December 25, 2026. Postgres 16 with 3 GB of shared buffers, on the same machine as the API: 4 cores, 15 GB of memory. 15 reads of each page, after a warm-up.

| Page | Case | Read by | p50 ms | p95 ms | Target | |
| --- | --- | --- | ---: | ---: | ---: | --- |
| entity | a person | visitor | 10.3 | 15.1 | 100 | ok |
| entity | a person | editor | 8.5 | 11.5 | 100 | ok |
| entity | a person who was merged | visitor | 9.3 | 19.1 | 100 | ok |
| entity | a person who was merged | editor | 9.0 | 10.6 | 100 | ok |
| entity | 100,000 followers | visitor | 12.3 | 17.3 | 100 | ok |
| entity | 100,000 followers | editor | 15.1 | 22.0 | 100 | ok |
| entity | follows 100,000 | visitor | 18.2 | 23.6 | 100 | ok |
| entity | follows 100,000 | editor | 18.5 | 23.3 | 100 | ok |
| entity | one page of followers | visitor | 7.3 | 9.1 | 100 | ok |
| entity | one page of followers | editor | 7.6 | 10.2 | 100 | ok |
| entity | a timeline | visitor | 4.8 | 6.6 | 100 | ok |
| entity | a timeline | editor | 5.4 | 6.3 | 100 | ok |
| search | "Paul Allen" | visitor | 31.7 | 37.3 | 150 | ok |
| search | "Paul Allen" | editor | 60.6 | 80.7 | 150 | ok |
| search | "john smith" | visitor | 23.9 | 33.0 | 150 | ok |
| search | "john smith" | editor | 62.5 | 78.9 | 150 | ok |
| search | "smith" | visitor | 26.1 | 29.0 | 150 | ok |
| search | "smith" | editor | 54.3 | 72.2 | 150 | ok |
| search | "dan" | visitor | 44.0 | 59.6 | 150 | ok |
| search | "dan" | editor | 70.3 | 98.0 | 150 | ok |
| search | "jonh smiht" | visitor | 16.0 | 21.9 | 150 | ok |
| search | "jonh smiht" | editor | 80.0 | 101.7 | 150 | ok |
| search | "zzyzx nobody" | visitor | 6.2 | 8.3 | 150 | ok |
| search | "zzyzx nobody" | editor | 63.7 | 88.8 | 150 | ok |
| search | "Rosfastein Foods 77" | visitor | 10.9 | 12.1 | 150 | ok |
| search | "Rosfastein Foods 77" | editor | 51.4 | 72.1 | 150 | ok |
| table | everyone, by name | visitor | 53.8 | 71.6 | 200 | ok |
| table | everyone, by name | editor | 73.4 | 84.3 | 200 | ok |
| table | everyone, by name, Z first | visitor | 50.3 | 56.5 | 200 | ok |
| table | everyone, by name, Z first | editor | 65.2 | 79.8 | 200 | ok |
| table | everyone, by id | visitor | 71.7 | 86.5 | 200 | ok |
| table | everyone, by id | editor | 14.4 | 22.6 | 200 | ok |
| table | name contains smith | visitor | 305.7 | 376.9 | 200 | over |
| table | name contains smith | editor | 392.5 | 427.1 | 200 | over |
| table | follows a small account | visitor | 64.9 | 79.4 | 200 | ok |
| table | follows a small account | editor | 66.7 | 81.7 | 200 | ok |
| table | follows an account with 100,000 followers | visitor | 113.4 | 137.7 | 200 | ok |
| table | follows an account with 100,000 followers | editor | 140.3 | 158.5 | 200 | ok |
| table | follows two such accounts | visitor | 442.8 | 529.6 | 200 | over |
| table | follows two such accounts | editor | 444.3 | 497.6 | 200 | over |
| table | every company, biggest first | visitor | 55.1 | 69.3 | 200 | ok |
| table | every company, biggest first | editor | 54.9 | 61.3 | 200 | ok |
| table | the Team's contacts, by name | editor | 262.0 | 292.1 | 200 | over |
| board | pipeline of 500 cards | editor | 31.4 | 43.9 | 200 | ok |

## What is still over

Three tables, all with thousands of matches that have to be checked one by one. Most of the time is the exact count, which goes up to 10,000, and the sort of everything that matches.

- 9,000 people whose name contains "smith".
- The 2,200 people who follow two accounts, one with 100,000 followers and one with 25,000: both lists of followers are read in full.
- A Team's 10,000 contacts, sorted by name.

A sort that no index serves (a text field other than the name, or a number of links) is refused in a kind with more than 100,000 entries unless a filter narrows it down (CONTRACTS §6).

## Size

A link takes about 1.1 KB: 700 bytes for the claim with its indexes and 440 for its row in the change feed. So 10 million links are 12 GB, and 100 million would be about 115 GB. Kept as pairs of numbers in a table of their own, they would take a tenth of that. We looked at this and left it: reading an entry costs the same however many links there are, the disk is cheap, and every reader (folding, filters, sorting, removal, history, export) would have to know a second place where facts live. Look again when a graph passes 100 million links, or when loading becomes the limit: about 7,000 facts a second go through the write door.
