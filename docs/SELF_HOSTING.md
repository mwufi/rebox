# Run your own Rebox

You need a machine with [Docker](https://docs.docker.com/engine/install/) (Compose 2.30 or newer), about 2 GB of memory and 10 GB of disk. A laptop, a small cloud server or a machine inside your company all work.

## Install

```bash
curl -fsSL https://raw.githubusercontent.com/mwufi/rebox/main/install.sh | sh -s -- --name "Reading room"
```

This makes a folder called `rebox`, starts the server and prints two things: its address, and a **setup link**. Open the link to become the owner. It works once.

The page then asks what the graph is about: people and companies, funds and rounds, groups and events, research papers, authors and books, or a blank start. The same choice from the command line:

```bash
./rebox template people --sample   # people, companies, launches: a firm or a startup scene
./rebox template venture --sample  # the same, with funds and funding rounds
./rebox template market --sample   # and with products and valuations
./rebox template community --sample # groups, events and who comes: clubs and organisers
./rebox template research --sample # papers, researchers, labs: a reading group or a field
./rebox template books --sample    # authors, books, series: readers and fan communities
./rebox template blank             # topics and links; add your own kinds
```

`--sample` adds a few entries to look at. `./rebox template --remove-sample` deletes them again, except the ones somebody has added to. `--template books --sample` during the install does it in one go.

From a git clone, run `./rebox up --name "Reading room"` in the clone instead. That is also the quickest way to try a branch.

Every password and token is made on your machine during the install and kept in `rebox.env`. Nothing uses a default password.

### On a server you reach over SSH

Without a domain, Rebox listens only on the machine itself. Forward the port from your own computer, then open the setup link there:

```bash
ssh -L 3000:localhost:3000 you@your-server
```

### With a real address and HTTPS

1. Point a DNS record, such as `graph.example.org`, at the server.
2. Open ports 80 and 443 in its firewall.
3. Run `./rebox up --domain graph.example.org`.

The certificate is issued and renewed by itself. For an address that only exists inside a VPN, add `--private-tls`; browsers will warn until they trust the server's own certificate authority.

Visitors get a budget of searches and changes a minute, counted by address, so one script cannot take the server down for everyone. If you put your own proxy in front instead of using `--domain`, run `./rebox set REBOX_TRUST_PROXY=true`, or everyone behind it shares one budget. Docker Desktop and rootless Docker hide callers' addresses in the same way; use Docker Engine on Linux for a public graph.

## A graph for a community

For a fan site, a reading group or a map of a local scene, run by one person on a small server.

1. Install it with an address: `./rebox up --name "Gothic novels" --domain novels.example.org`.
2. Open the setup link, enter your name and choose **Everyone** under who can read it. Then pick the template and press **Start**.
3. Let people in. Under **Settings → People**, **Invite** makes a link you can post in a chat. To let strangers join by themselves, turn on a [way to sign in](SIGN_IN.md) and set **Who can join** to anyone who signs in.
4. Under **Settings → Graph**, add a contact address for corrections and removals, and the licence of the data. **Changes by members** says what happens when a member edits: with most templates it goes to a steward first, and with the people and venture templates it is not taken until you change this. Make the people you trust to check changes stewards.
5. Set up [alerts](#alerts), and copy the [backups](#backups) to another machine.

## A graph for a firm

For a team that keeps its people, companies and deal flow to itself.

1. **Pick the machine.** Use one in the firm's own cloud account, reachable over the firm's VPN if there is one. Anyone with access to that machine or to a backup file can read everything, personal lists included, so give it to few people.
2. **Install it closed:** `./rebox up --name "Acme Ventures" --domain rebox.acme.example --template people --members-only`. Only signed-in people can read it, and the owner cannot open it to everyone by mistake. On a VPN address, add `--private-tls`.
3. **Connect the firm's sign-in.** For Google Workspace, make a client as described in [SIGN_IN.md](SIGN_IN.md), then run:

   ```bash
   ./rebox set GOOGLE_CLIENT_ID=... GOOGLE_CLIENT_SECRET=...
   ```

   Okta, Microsoft Entra and others work through the `OIDC_` settings on the same page. Until somebody has connected a sign-in, an owner can get into their account by making them a sign-in link. That signs the person out and is listed on their account page.
4. **Let the team in.** Under **Settings → People**, add the firm's email domain with the role **Editor** for people who add and correct entries, or **Member** for people who only read. Colleagues then sign in without an invite. When somebody leaves, **Remove access** signs them out at once and keeps what they added.
5. **Fill it.** `./rebox bots on hn wikidata` collects public companies and founders. What the team adds itself stays on this server.
6. **Set up the deal flow.** **Deals** under **Team** in the sidebar is there from the start, with stages from first look to signed; rename or remove what does not fit. **Fields and data** below it has **New pipeline**, for fundraising or hiring, and **Import a CSV**, which brings in the list the firm already has and shows what it will do before it does it. Editors see the team's pipelines, notes and tasks; members and visitors do not.
7. **Before the firm relies on it,** send [alerts](#alerts) to a channel somebody reads, copy the [backups](#backups) to another machine every night, and try a [restore](#restore) once on a spare one. Backups hold the firm's data and the server's secrets, so keep them where you would keep a password export.
8. **If the firm is audited** (SOC 2), follow [SOC2.md](SOC2.md): five settings, `./rebox audit`, and what the firm has to do itself.

## Everyday commands

Run these in the `rebox` folder.

| Command | What it does |
| --- | --- |
| `./rebox audit` | compares the server with what a [SOC 2](SOC2.md) audit asks for |
| `./rebox status` | version, health, last backup, disk space and anything that is wrong |
| `./rebox setup-link` | prints the setup link again, until someone has used it |
| `./rebox sign-in-link <account id>` | a one-time sign-in link for someone who is locked out; without an id it lists the accounts |
| `./rebox set KEY=value` | changes a setting and restarts |
| `./rebox logs` | follows the logs |
| `./rebox security-log` | who signed in, changed people or settings, or took data out, as CSV |
| `./rebox stop` / `./rebox up` | stops and starts; the data stays |

Settings live in `rebox.env`. `.env.example` describes each one, including the API keys that turn on more sources.

## Bots

A new graph is empty and nothing writes to it by itself. To fill it from the outside world, name the sources you want (they need the `people` template):

```bash
./rebox bots on hn wikidata
./rebox bots off
```

`docs/SOURCES.md` says what each source fetches and which ones need a key.

## Calendars

Anyone on the team can connect their own calendar in **Settings > Calendar** with its private link (in Google Calendar on a computer: Settings, the calendar, Integrate calendar, Secret address in iCal format). Entries then show who met them and when. The team sees no titles unless the person shares them.

The server reads each calendar every hour, straight from the internet over HTTPS. The links are stored in the database, so they are in its backups too. A person can reset their link in Google at any time.

## Following a public graph

Your server can keep a live copy of a public Rebox graph, with your private facts on top. As an owner, open **Settings > Public graphs** and enter its address. The first copy takes a few seconds for thousands of entries and longer for a large graph; after that, changes there arrive within seconds. Your people then search only your server. The copy counts towards your disk and your backups.

- The other graph must be open to everyone, answer over HTTPS, and list its address in `REBOX_ORIGINS`.
- You get what that graph says itself, not what it has copied from others. To have that too, follow those graphs as well.
- To send facts back, someone with an account there makes a key under **Settings > Apps > Make a key for another graph**, and an owner here pastes it. A key that suggests sends to their review; one from an editor or owner there can publish at once. Nothing is sent by itself: a steward here opens an entry, chooses **Send to** in its menu, and ticks the facts.
- That key is stored in your database, so it is in its backups too. End it over there at any time.
- **Stop following** takes the copy out again. What your team said stays.

## Assistants

Claude and other assistants can answer from the graph over MCP. Each person connects their own under **Settings → Assistants** and chooses what it sees: what everyone sees, the team's space too, or all that they see themselves. They can end it there at any time.

- **Claude on the web, on a phone or in its app** signs in: add a custom connector with the address from that page. It calls from Anthropic's network, so the server needs an address and a certificate that work on the internet. A server on your own network only cannot be reached this way.
- **Claude Code** connects from the person's own computer, so it also works on a private network.
- **Anything else that speaks MCP** can use a key.

## Alerts

Rebox checks itself every five minutes: did the backups work, are the bots running, is the disk filling up, is somebody trying to get in. Give it a web address to tell you:

```bash
./rebox alerts https://hooks.slack.com/services/...
```

You get a test message at once, then one message when something breaks and one when it is fixed. Slack, Mattermost and Google Chat addresses work as they are. For Discord, add `/slack` to the end of the webhook address. `./rebox alerts off` stops them.

A server that is down cannot send anything. For that, let an uptime service of your choice open `https://<your address>/health` every few minutes; it answers 200 while all is well.

| Message | What to do |
| --- | --- |
| The last backup failed / No backup for … hours | `./rebox logs backup` says why. Most often the disk is full: free some space, then run `./rebox backup` |
| The … bot keeps failing | `./rebox logs worker`. A key that ran out: `./rebox set EXA_API_KEY=...`. To go on without it, run `./rebox bots on` with the others |
| The bots have stopped | `./rebox up` starts them again |
| … sign-ins or requests were refused in the last hour | Somebody is trying keys, or a script still uses an old one. Settings → Security log says from where |
| The disk is almost full | Keep fewer backups (`./rebox set BACKUP_KEEP=7`), and run `docker image prune` to delete leftovers of old builds |

## Who can get in

**Settings → People** lists every account: how the person signs in, their role, when they were last here, and whether they have an API token, which lasts until somebody ends it. To go through the list with a colleague, press **Download CSV**, or run:

```
./rebox people > people-2026-12.csv
```

The download is written to the security log, which shows that the review took place.

A browser stays signed in for 30 days. For a firm that signs in with its own provider, a day is better, because the provider then checks the person every morning. To also end sessions that nobody used for an hour:

```
./rebox set REBOX_SESSION_DAYS=1 REBOX_IDLE_MINUTES=60
```

Someone who came in with a link and has no provider needs a new link when their session ends.

## The security log

**Settings → Security log** shows owners who signed in, who was refused, who changed people, settings and bots, and who downloaded or deleted the Team's data, each with the time and the address it came from. **Download CSV** saves all of it, and so does this:

```
./rebox security-log > security-log.csv
```

- Nobody can change or delete an event through Rebox. Events are kept for 400 days; `./rebox set REBOX_LOG_DAYS=730` keeps them for two years.
- Somebody with root on the server can reach the database, so a firm that needs proof keeps a copy elsewhere. Every event is also a line in the server's own log (`./rebox logs api`) with `"msg":"security"`. Point your log collector at Docker's logs.
- What the operator does with `./rebox` appears as `admin`. Who had a shell on the server is in the server's own log.

## Backups

The server backs itself up every day at 03:30 UTC into `backups/` and keeps the newest 14. Change this with `./rebox set BACKUP_AT=01:00 BACKUP_KEEP=30`. For one right now: `./rebox backup`.

One file holds everything: facts, accounts, personal lists, settings, the server's identity and secrets, and the records the bots fetched. **It is on the same disk as the server**, so copy the folder somewhere else as well, for example nightly from another machine:

```bash
rsync -a you@your-server:rebox/backups/ ~/rebox-backups/
```

### Encrypt them

```bash
./rebox backup-key
```

From then on every backup is encrypted (AES-256, with GnuPG), and the command prints the key. Keep it where you keep passwords, away from the backups: **without it nobody can open them, and nobody can make a new one for you.** The server keeps the key in `rebox.env` as well, so that it can back itself up at night. This protects copies on other disks and in the cloud; for this server's own disk, turn on disk encryption where you rent or run the machine.

Only the first lines of a file stay readable: when it was made, by which version, and how many entries, facts and accounts are in it. Backups from before you turned this on stay as they are, so delete the copies you don't want to keep. When somebody who knew the key leaves, `./rebox backup-key new` makes another; older files still need the old one.

### Restore

Over a running server (it asks first, takes the server offline, and backs up what is there now):

```bash
./rebox restore backups/rebox-20260101-033000-daily.tar
```

Onto an empty machine:

```bash
curl -fsSL https://raw.githubusercontent.com/mwufi/rebox/main/install.sh | sh -s -- --restore rebox-20260101-033000-daily.tar
```

A backup from before an entry was taken down brings that entry back, so take it down again after restoring.

An encrypted backup asks for its key when this server does not have it. In a script, put it in `REBOX_BACKUP_KEY`.

The old data is replaced only after the backup has been loaded and its counts checked, so a damaged file changes nothing. The restored server is the same server to everyone who had connected to it: their sign-ins and saved lists still work. If its address changed too, run `./rebox up --domain <new address>`.

## Upgrades

```bash
./rebox upgrade             # the newest release
./rebox upgrade v1.2.0      # or a particular one
```

An upgrade downloads the new version, takes the server offline, makes a backup and starts the new version. **Nobody can read or change anything from the backup until the new version answers**: seconds for a small graph, longer for a large one. That way the backup holds every change that was accepted. If the backup fails or you interrupt it, the server starts again as it was; if the machine itself goes down meanwhile, run `./rebox up`.

If the new version does not start, or you don't like it, `./rebox rollback` returns to the version and the data from before. It leads to the last version that worked, also when you tried another one after a failure. What was written since the upgrade is only in the backup that the rollback makes, `rebox-…-before-restore.tar`; the old version cannot open it, a newer one can. To try a failed upgrade again, run the same command again. [The upgrade rehearsal](UPGRADE_REHEARSAL.md) has a checklist.

In a git clone, check out the version you want and then run `./rebox upgrade`.

To check that the images were built from this repository and not changed since, with [GitHub's command line tool](https://cli.github.com):

```bash
gh attestation verify oci://ghcr.io/mwufi/rebox-api:v1.2.0 --repo mwufi/rebox
```

Each release from v1.0.0 also has a list of every package inside its images (SBOM), for whoever keeps track of those at your firm.

## Moving to a new address

People who connected to your graph saved its address. To take them along:

1. Restore a fresh backup on the new machine and run `./rebox up --domain new.example.org` there. It is the same server to everyone, because its identity is in the backup.
2. On the old machine, run `./rebox set REBOX_MOVED_TO=https://new.example.org`, and keep it running for a few weeks. Explorers follow by themselves once the new address proves it is the same server; saved sign-ins and links keep working.

A changed domain on the same machine works the same way: something has to keep answering at the old address.

## Removing it

`./rebox stop`, then `docker volume ls` shows the volumes that hold the data (`rebox_pgdata`, `rebox_rawdata`, `rebox_caddydata`). Deleting them and the folder deletes the graph for good.
