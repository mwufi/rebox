# Upgrade rehearsal

What happens when a server from before the programmable graph moves to a later version, and what gets its data back when that goes wrong. [`scripts/rehearse-upgrade.mjs`](../scripts/rehearse-upgrade.mjs) does it on throwaway servers with invented data and prints every number below.

**Ready, for these exact versions, on an install made by `install.sh` with the bots off.** Rehearse again before recommending any later one.

| From | To | New migrations | Facts | Checks |
| --- | --- | --- | --- | --- |
| `d2d7e28` (PR 124) | `2cd3227` (main, PR 137) | 0081 to 0130, 15 of them | 201,031 | 52 of 52 |
| `d2d7e28` (PR 124) | `42253d7` (PR 131) | 0081 to 0123, 14 of them | 201,031 | 52 of 52 |
| `d2d7e28` (PR 124) | `a1f39a3` (PR 127) | 0081 to 0095, 7 of them | 2,041 | 51 of 51 |
| `a1f39a3` (PR 127) | `42253d7` (PR 131) | 0100 to 0123, 7 of them | 2,041 | 51 of 51 |
| `d2d7e28` (PR 124) | `8ddf874` (the safer upgrade command) | 0081 to 0140, 16 of them | 2,041 | 52 of 52 |
| `89e9522` (the safer upgrade command) | `8ddf874` | none; it tests the command | 2,041 | 53 of 53 |

Run on 26 December 2026. The times and sizes below are from the first row.

## Checklist for an upgrade

`./rebox upgrade` makes the backup and `./rebox rollback` undoes it. The rest is up to the person at the keyboard. The names below are those of a normal install in a folder called `rebox`.

1. **Write down where you are.** `./rebox status` gives the version, the size of the database and the free disk. Keep at least the size of the database plus three backups free.
2. **Prove that a backup opens.** Run `./rebox backup`, copy the file to another machine, and restore it there with the version you run today. Open a private list and a team note, not only the start page.
3. **Pause every writer, if your version is older than this page.** `./rebox bots off` if they are on, then `docker stop rebox-api-1`. The graph is offline from here. A version that has this page in its `docs` folder does this by itself. An older one goes on accepting changes after the backup is made (see [below](#changes-made-after-the-backup)), and it is the version you leave that runs the upgrade.
4. **Upgrade** to a named version: `./rebox upgrade v1.2.0`, or in a git clone check that version out and run `./rebox upgrade`.
5. **Note the backup** it prints, `rebox-…-before-upgrade.tar`, and copy it off the machine. It is the way back.
6. **Check.** `./rebox status` ends with "no problems found". Sign in, open a private list, a saved view and a team note, and look at the same pages signed out.
7. **Turn the bots back on** once you are sure.

Go back if the upgrade says the version did not start, if `./rebox status` reports a problem you cannot explain, or if step 6 shows something missing or something private:

```bash
./rebox rollback
```

From a version older than this page, do that **before** you try another version after a failure. If you already tried one, `rollback` leads to the version that failed. Then go back by hand, with the version and the backup you noted:

```bash
ln -sfn versions/<old version> current
./rebox restore backups/rebox-<time>-before-upgrade.tar
```

In a git clone, check out the old version yourself before `./rebox rollback` or the restore.

## How long it takes

On a 4-core cloud machine with 16 GB of memory, with the new images already on it. A release has to be downloaded first, which happens after the backup and lengthens step 4 but, without a pause, not the time offline.

| 51,013 entries, 201,031 facts, database of 266 MB | Seconds |
| --- | --- |
| Backup (6.6 MB; invented text compresses well) | 1.5 |
| Upgrade, all of it | 5.5 |
| Offline during it, with writers paused | 5.5 |
| From the first new migration to the last | 0.8 |
| Rollback, all of it | 14.0 |
| Offline during it | 10.2 |
| A version that does not start, until `./rebox upgrade` gives up | 65 |
| Offline from that failure to the end of the rollback | 84 |

The last four were measured while a second test server was busy on the same machine, so they are a little high.

For this fixture, plan 10 seconds for an upgrade that works and a minute and a half for one that does not. A larger graph takes longer to back up and restore, and these numbers do not say how much.

**Disk.** The database's files grew by at most 34 MB while the migrations ran, 0094's new index included, from 753 to 787 MB with the write-ahead log. The backups folder briefly held 11 MB more for a 6.6 MB backup.

## What was checked

The old server is filled through its own API: two templates, an owner, an editor and a member, public facts from three bots with sources and dates, a merged person, a private list, a saved view of one's own and one of the team's, private and team notes, a task, an edit and a suggestion.

- **The restore, before anything else.** The backup is loaded on an empty machine running the old version. Every row of 60 tables and 114 answers, asked by a visitor, a member, an editor, an owner and the admin token, are the same as on the original.
- **The upgrade.** Exactly the new migrations ran. Three facts changed, each one that a migration is there to correct:
  - 0090: one job whose end was the day the bio was read. It is now past, without an end. A job with a real end date is untouched.
  - 0095: a chief executive's two dated terms from Wikidata, which are two periods now instead of one.
- **Everything else is as it was:** dates, sources, saved views, lists, notes, accounts. No private word reached anybody new, `/v0/copy` included. No sample entries appeared.
- **The migrations a second time.** Nothing was applied and not one row changed.
- **Rollback, and a second upgrade after it.** The rollback brings back every row and every answer. The second upgrade gives the same result as the first.
- **Three failures.** A server that exits after its migrations ran, a migration that fails, and a fixed version on top of that one. Each ends with every row back.

`scripts/test-selfhost.sh` already covers the install, HTTPS, encrypted and damaged backups, a migration that fails, and data from before migration 0011. It upgrades a version to a copy of itself and looks at a name or two, so it does not run real migrations over a filled graph, compare what people can see, try a server that does not start, or measure anything.

## What the old data cannot tell

The old version kept one period for each pair of person and company. When two sources describe two stays, both are stored with their dates, but the page shows only the winner. **The upgrade does not split them**, because two sources with different dates can also be two accounts of one stay. "View sources" shows both. To make them two, add the missing one with **Add another period**. A return recorded after the upgrade is a period of its own from the start.

Where 0090 cleared an end date, the real one was never known. For links from before the upgrade, `noticed_at` in a monitor is the last time the fact was written, which can be later than when it was first learned.

## Changes made after the backup

Before this page, `./rebox upgrade` made its backup while the server still ran. With a client adding one entry after another, the old version accepted 10 to 24 more between the backup and the switch. The upgrade kept all of them, and 33 to 51 attempts got no connection. **A rollback drops them**, with everything written on the new version.

They are not gone. The rollback first saves what is there as `rebox-…-before-restore.tar`. The old version refuses to load that file, rightly, because its schema is newer. To get the changes back, upgrade again and run `./rebox restore` with it. That was tested. It replaces the whole graph, so changes made on the old version in the meantime are lost unless you add them again: nothing merges the two.

## Changed because of this

`./rebox upgrade` now downloads first, stops the API and the bots, and only then makes its backup; a rollback and a restore stop them before their backup too. If the backup fails or is interrupted, the same containers start again. A failed upgrade can be tried again, and `rollback` leads to the last version that worked. `scripts/test-selfhost.sh` checks all of it.

Still open: the backup that a rollback makes carries the old version's name with the new schema, so refusing it says "this backup is from a newer Rebox" and then names the old one.

## Not tested

- Real data, or a graph larger than 201,031 facts.
- The bots' own container during an upgrade. Their writes were made through the API as they make them.
- A git clone, HTTPS or encrypted backups in this rehearsal; a Mac; a slow disk; a disk that fills up.
- Downloading a release. The images were built from the source here, without Debian's latest updates and with `psql` from the official Postgres image, because this machine could not reach Debian's servers.

## Run it again

```bash
node scripts/rehearse-upgrade.mjs --from d2d7e28 --to <candidate> --people 50000 --out result.json
```

It needs Docker, git, Node 22 and both revisions in the clone, and takes about 3 minutes after the images are built. Everything it makes is named after its port (`--port`, 3950 unless you say otherwise), so runs on different ports can go side by side. It keeps the images and removes the rest, except for one or two empty volumes without a name that Compose leaves behind when it replaces a container. A failed check ends with status 1.
