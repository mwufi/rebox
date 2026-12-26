# SOC 2

For a firm that runs Rebox on its own servers and is audited, or is about to be.

SOC 2 is an auditor's report on how a firm works, measured against the [Trust Services Criteria](https://www.aicpa-cima.com/resources/article/2017-trust-services-criteria-with-revised-points-of-focus-2022). No software has it or can give it to you. Rebox can do three things: have the controls an auditor asks for, leave a record of them, and show which of them your server uses. The rest is the firm's own work, listed below.

## Set up the server

```bash
./rebox up --name "Acme Ventures" --domain rebox.acme.example --template people --members-only
./rebox set GOOGLE_CLIENT_ID=... GOOGLE_CLIENT_SECRET=...     # or another provider: SIGN_IN.md
./rebox set REBOX_SESSION_DAYS=1 REBOX_IDLE_MINUTES=60
./rebox alerts https://hooks.example.org/...
./rebox backup-key
./rebox audit
```

`./rebox audit` compares the server with this page, names what is still to be fixed, and prints a dated report. Keep one every month:

```bash
./rebox audit > audit-2026-12.txt
```

## What Rebox does, and what to show

| Criterion | What Rebox does | What to show the auditor |
| --- | --- | --- |
| CC6.1 Access | Sign-in through your provider. Four roles, checked on every request. Private spaces are kept apart by the database itself. Tokens are stored as hashes | `./rebox audit`; Settings → People |
| CC6.2 Joining and leaving | Invites, or your own email domain. **Remove access** ends every session, token and assistant at once | `./rebox people`; `account.*` and `invite.*` in the security log |
| CC6.3 Least access | New people are members. Only owners manage people, only editors see the Team's data. An assistant sees what its person chose and never more than they do | `./rebox people` from each review; `account.changed` in the security log |
| CC6.5 Disposal | Entries can be taken down everywhere. Only the newest nightly backups are kept (`BACKUP_KEEP`, 14) | `entry.removed` in the security log |
| CC6.6 Threats from outside | One way in, HTTPS. Limits on repeated tries. The database is on a network without internet | `./rebox audit`; `sign_in.refused` in the security log |
| CC6.7 Data on the move | HTTPS with HSTS. Downloads of the Team's data are logged. Backups are encrypted | `team.exported` in the security log |
| CC6.8 Software you did not choose | Images are fixed by version and signed where they were built. Containers have no rights they do not need | `gh attestation verify` ([how](SELF_HOSTING.md#upgrades)) |
| CC7.1 Known vulnerabilities | Packages and images are scanned every week and before each release | [The scans](https://github.com/mwufi/rebox/actions/workflows/scan.yml); the package list of each release |
| CC7.2 Watching | Health is checked every five minutes. Failures and many refused sign-ins raise an alert | The channel your alerts go to; `alert.tested` in the security log |
| CC7.3, CC7.4 Incidents | The security log says who did what, when, and from which address | `./rebox security-log` |
| CC7.5, A1.2 Recovery | A backup every night and before each upgrade. Upgrades can be undone | `./rebox status`; the backups folder |
| CC8.1 Changes | Each release passes every test before it appears, with the changes in its notes | [The releases](https://github.com/mwufi/rebox/releases) |
| C1.1 Confidential data | The Team space is closed to members and visitors. What people keep for themselves is closed to owners too, once they sign in with a provider | `./rebox audit` |

## What the firm does itself

**Once**

- [ ] Turn on disk encryption where the machine runs. Rebox does not encrypt its database files. (CC6.1)
- [ ] Require two steps at your sign-in provider, and for whoever logs in to the machine. (CC6.1)
- [ ] Write down who may log in to the machine. They can read everything, and the admin token in `rebox.env` can make an owner. Two or three people are enough. (CC6.1, CC6.3)
- [ ] Copy the backups to another place every night, and keep their key in the firm's password manager. (A1.2)
- [ ] Send Docker's logs to a collector that nobody on the machine can change. Every security event is in them as `"msg":"security"`. (CC7.2)
- [ ] Decide who acts on an alert, how fast, and who tells your clients if data got out. (CC7.4)
- [ ] Decide how long you keep backups and data about people. (C1.2)
- [ ] Put the host and your sign-in provider on your list of vendors, with their own SOC 2 reports. Rebox's makers get no data from your server, so they are a source of software and not a processor. If you turn on bots, their sources belong on the list too. (CC9.2)

**Every month**

- [ ] Run `./rebox audit`, fix what it names, keep the report.
- [ ] Upgrade when there is a release. Note who decided it and when. (CC7.1, CC8.1)
- [ ] Install the updates of the machine itself. (CC7.1)

**Every quarter**

- [ ] Go through `./rebox people` with somebody who knows the team. End what nobody needs, and keep the file with a note of who looked at it. (CC6.2, CC6.3)
- [ ] Read the security log for refused sign-ins, new owners and downloads. (CC7.3)

**Every year, and after a big change**

- [ ] Restore a backup on a spare machine, and write down how long it took. (A1.3)
- [ ] Play through an incident: a stolen laptop, a lost server. (CC7.5)

**When somebody leaves:** end their account at your provider and press **Remove access** in Rebox the same day. If they could log in to the machine, also run `./rebox backup-key new`, and change `ADMIN_TOKEN` and `INGEST_TOKEN` with `./rebox set`.

## What an auditor may still ask about

- There is no automatic removal from your provider (SCIM). With `REBOX_SESSION_DAYS=1` somebody who was ended there is out of Rebox within a day. API tokens go on, so end those by hand.
- API tokens have no end date. `./rebox audit` names those nobody used for 90 days.
- An assistant that reads the Team space sends what it reads to whoever makes it. `./rebox people` names the assistants of each person, and the security log says when each was connected and what it may see. Decide which ones the firm allows. One that signed in says which site it came from; one on a computer (`localhost`) can only be taken at its word.
- An account can be closed but not deleted, so that the history keeps its author.
- The security log records downloads of the Team's data and of the lists above. Somebody who reads many pages one by one is only in the request log (`./rebox logs api`), with name and address.
- What the operator does with `./rebox` is logged as `admin`, whoever it was. Who was logged in to the machine is in the machine's own log.
- Backups made by hand with `./rebox backup` stay until you delete them.
- Nobody outside the project has tried to break into Rebox. An auditor may want a penetration test of your server. (CC4.1)
- Rebox runs on one machine. If your report covers availability, say how long a restore takes, and that this is how you come back.
