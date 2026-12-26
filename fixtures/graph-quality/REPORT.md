# Can the graph be trusted?

39 made-up scenarios, 37 pass and 2 fail. Sign-off is blocked by false departures.

## Failures out of expectations

|  | False merges | Missed matches | False departures | Evidence mismatches | Private details visible | Other wrong answers | Records held for review |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| access |  | 0 / 1 |  |  | 0 / 82 | 0 / 11 |  |
| copies | 0 / 2 | 0 / 2 | 0 / 1 |  | 0 / 12 | 0 / 7 |  |
| evidence |  |  |  | 2 / 14 | 0 / 9 |  |  |
| freshness |  |  | 0 / 1 | 0 / 10 |  | 0 / 1 |  |
| identity | 0 / 11 | 0 / 2 |  |  |  |  | 14 / 76 |
| queries | 0 / 1 | 0 / 7 |  | 0 / 2 |  | 0 / 9 |  |
| time |  |  | 1 / 5 |  |  | 0 / 10 |  |
| **all** | 0 / 14 | 0 / 12 | 1 / 7 | 2 / 26 | 0 / 103 | 0 / 38 | 14 / 76 |

An expectation counts once and fails if any play of it fails. Records held for review count every play, because what is held depends on what came first.

## What fails

- **evidence-03, one of two sources takes its statement back.** When one bot takes back its own statement, a fact that another source still states disappears, with its evidence. For brief 11.
  - apps/api/src/fold.ts, winnerOrder: the newest claim wins, and a withdrawal counts as a claim. docs/GRAPH.md says so, so this is a question about the contract first: should a bot's withdrawal hide what others say?
- **time-05, a second source confirms a departure already read.** A departure that has been read is reported again when a second source confirms it with the same dates. For briefs 03, 11.
  - apps/api/src/graph/operations.ts, monitor: noticed_at comes from the claim that wins now, and the newest source wins. The first time anyone recorded this ending is not used.

## Nobody could tell

Questions without a right answer in these records. They are in none of the numbers above.

- evidence-02: Has Hugo left Cairn? Rebox said: nothing; or, in another order, 2023-05-31T00:00:00.000Z.
- identity-01: Is bare + fernway one? Rebox said: apart.
- identity-01: Is bare + coldwell one? Rebox said: apart.
- identity-03: Is muddled + poet one? Rebox said: asked.
- identity-03: Is muddled + novelist one? Rebox said: asked.
- identity-05: Is mixed + lena one? Rebox said: asked; or, in another order, apart.
- identity-05: Is mixed + lea one? Rebox said: asked; or, in another order, joined.
- identity-07: Is one + two one? Rebox said: apart.

## Real data

Unmeasured. No authorized, redacted sample exists, so nothing here says how often these errors happen in a real graph.
