# Can an owner set up a graph without code?

**Yes.** Tested on 26 December 2026 at `9cc8b875` (main, PR 146) by a reviewer who had written none of it, from the docs, the app and the API. Two empty servers got kinds, a link, a field, two questions and two page sections that Rebox had never seen. It took one JSON file each: no edit to the code, no restart, no migration.

| Decision | Verdict |
| --- | --- |
| The milestone: a relationship, a question and a page section from data | **Go** |
| Upgrading a server to `9cc8b875` | **Go**, after a backup, with [the checklist](UPGRADE_REHEARSAL.md) |
| Publishing a release | **Not yet.** GitHub's checks never finished on `9cc8b875`: the next merge cancelled all but `infra`. The others passed here, except building the bots' image, which was not tried |
| Watching a list with the browser closed | **Go.** One ended job gave one update, 57 seconds later, and only its owner could read it |
| Sharing a shortlist with the team (PR 147) | Not judged. It was merged after this version |

Later commits, such as PRs 147 to 149, are not covered. `apps/api/test/acceptance.test.ts` goes on checking the main claim on each of them, with new made-up words at every run.

## What to fix

Nothing here blocks the milestone. In the order they matter:

1. **A page section hides the filters it uses.** An input with a default is neither shown nor mentioned, so the section can look like the whole answer. Fix this before people outside the team write files. Until then, say it in the title: "Used by, since 2015".
   - To see it: install a question about `bloom` with a `year` input whose default is 2015, and link two apiaries to Heather, from 2012 and from 2018. The page says "Foraged by 2" and, beside it, "Used by" with one. **See all** does show the year.
   - Cause: `apps/web/src/components/EntryQuestions.tsx` offers only inputs without a default.
2. **A template cannot be removed.** There is no route, and a file with no questions is refused. A mistake can only be replaced by a file with the same `id` and at least one question. The questions stay in everybody's Explore until then.
3. **One bot can hide what another still says.** This is scenario `evidence-03`, on record as a known failure. It loses a fact and reveals nothing. PR 145 is about it.
4. **Checks on main are cancelled by the next merge** (`cancel-in-progress` in `ci.yml`). Before a release, let one commit finish.
5. **A saved question reopens as a custom query**, without its inputs. The answer is the same. `docs/GRAPH.md` says so.
6. **The built-in searches are still code.** That is fine: installed questions do not need them.

## Where a new owner got stuck

- `start_year` needs both `from` and `to`. The guide lists them as places for an input and does not say that one alone is refused. The preview named the exact place, so it took a minute.
- Nothing else. Paths in the error messages were right every time, and the preview said what would be added.

## What was tested

| Claim | Result |
| --- | --- |
| Words nobody had seen, on two Blank graphs | Installed, asked in Explore and answered on the page, on a wide screen and a phone. The second file had labels with quotes, `&` and `<b>`, and ids such as `via`, `input` and `list_kind` |
| Export, then import on the other graph | The same file came out again. Installing it twice changes nothing |
| Broken files | A cut-off file, another version and an unknown field are refused with the reason, before anything changes |
| All six kinds of question on the sample, `a1f39a3` against `9cc8b875` | The same 10 answers over HTTP and for an assistant. The browser shows as many rows wherever it prints a count |
| Old addresses and saved views, after `./rebox upgrade` | 8 old Explore addresses and 2 saved views give the same answers. The arrows of a path are now right. Nobody else sees the views |
| Founders | Idris Calloway, Kofi Almeida and Tomás Reyes-Oduya, each with the job and the founding that matched |
| Investors | Pebble Ventures and Saltmarsh Capital at Seed, each with the round and the fund |
| Books and poems | Five works about isolation, each with its author |
| A private job | Its owner gets 8 colleagues for Odile, a member and a visitor 7, with no trace of the eighth. Asking for its source is a 404 |
| A graph for members | A stranger gets 401 for the questions, the file, filling in and answers |
| An incomplete answer | Says so in Explore, on the page, over HTTP and to an assistant |

A company that 1,500 people worked at, through `POST /v0/graph`, the middle of 7 runs:

| Question | Rows | Partial | `a1f39a3` | `9cc8b875` |
| --- | ---: | --- | ---: | ---: |
| Similar | 25 | yes | 77 ms | 78 ms |
| Overlap | 25 | yes | 50 ms | 49 ms |
| Path | 1 | no | 6 ms | 6 ms |
| Monitor | 25 | yes | 73 ms | 79 ms |
| Discover | 100 | yes | 53 ms | 52 ms |

## Checks

The tests and builds of `apps/` and the walk in the browser ran at `ebfa4fa`. `9cc8b875` differs from it only in `rebox`, `scripts/` and `docs/`.

| Command | Result |
| --- | --- |
| `prove.mjs` of the brief, on `a1f39a3` and `9cc8b875` | 25 of 25 reads on both |
| API: typecheck, test | 1,092 passed |
| Web: typecheck, test, build | 369 passed |
| Client: typecheck, test, build | 23 passed |
| Worker: `ruff check`, `pytest` | 904 passed |
| `scripts/test-selfhost.sh` | 75 passed |
| `rehearse-upgrade.mjs --from d2d7e28 --to 9cc8b875 --people 5000` | 52 of 52, 7.8 s offline, rollback 9.5 s |
| `rehearse-upgrade.mjs --from a1f39a3 --to 9cc8b875 --people 500` | 51 of 51, 5.3 s offline, rollback 7.8 s |

Images were built on a changed Node base (`psql` from the Postgres image, no Debian updates), because Debian's servers cannot be reached from the test machine.

**Not tested:** real data, a Mac, HTTPS outside `test-selfhost.sh`, the bots against live sources, a file written by somebody who does not read JSON.

## Before a release

- [ ] Pick one commit, and let every GitHub check finish on it.
- [ ] `node scripts/rehearse-upgrade.mjs --from <version people run> --to <commit>`.
- [ ] Follow "Checklist for an upgrade" on a restored copy of the real graph.
- [ ] On an empty server, install a file with words of your own, ask its question, open its page section, and install the exported file on a second one.
- [ ] Open a private view and a private fact signed out: neither may show.
- [ ] Copy the open items of "What to fix" into the release notes.
- [ ] Then [RELEASING.md](RELEASING.md). Publishing is a decision of its own.
