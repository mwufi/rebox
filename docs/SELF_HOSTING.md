# Run your own Rebox

You need a machine with [Docker](https://docs.docker.com/engine/install/) (Compose 2.30 or newer), about 2 GB of memory and 10 GB of disk. A laptop, a small cloud server or a machine inside your company all work.

## Install

```bash
curl -fsSL https://raw.githubusercontent.com/mwufi/rebox/main/install.sh | sh -s -- --name "Reading room"
```

This makes a folder called `rebox`, starts the server and prints two things: its address, and a **setup link**. Open the link to become the owner. It works once.

A new graph is empty. Pick what it starts as:

```bash
./rebox template people --sample   # people, companies, launches: a firm or a startup scene
./rebox template books --sample    # authors, books, series: readers and fan communities
./rebox template blank             # topics and links; add your own kinds
```

`--sample` adds a few entries to look at. `./rebox template --remove-sample` deletes them again, except the ones somebody has added to. You can also choose during the install, with `--template books --sample`.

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

```bash
./rebox up --name "Gothic novels" --domain novels.example.org --template books
```

Everyone can read it, members can suggest changes, and stewards decide. The owner can change both in the explorer's settings.

## A graph for a firm

```bash
./rebox up --name "Acme Ventures" --domain rebox.acme.example --template people --members-only
```

Only signed-in people can read it, and only editors can write. `--members-only` also stops the owner from opening it to everyone by mistake. A few things to settle before the firm relies on it:

- **Where it runs.** Use a machine in the firm's own cloud account. The database is reachable only from inside the server; if the machine is on a private network, the explorer is too.
- **Who can see the machine can see everything.** Rebox hides personal lists and notes from everyone else, the owner included. A person with access to the machine or to a backup file can still read them.
- **Copy the backups somewhere else** (below). They hold the firm's data and the server's secrets, so keep them where you would keep a password export.

## Everyday commands

Run these in the `rebox` folder.

| Command | What it does |
| --- | --- |
| `./rebox status` | version, health, last backup and disk space |
| `./rebox setup-link` | prints the setup link again, until someone has used it |
| `./rebox sign-in-link <account id>` | a one-time sign-in link for someone who is locked out |
| `./rebox set KEY=value` | changes a setting and restarts |
| `./rebox logs` | follows the logs |
| `./rebox stop` / `./rebox up` | stops and starts; the data stays |

Settings live in `rebox.env`. `.env.example` describes each one, including the API keys that turn on more sources.

## Bots

A new graph is empty and nothing writes to it by itself. To fill it from the outside world, name the sources you want (they need the `people` template):

```bash
./rebox bots on hn wikidata
./rebox bots off
```

`docs/SOURCES.md` says what each source fetches and which ones need a key.

## Backups

The server backs itself up every day at 03:30 UTC into `backups/` and keeps the newest 14. Change this with `./rebox set BACKUP_AT=01:00 BACKUP_KEEP=30`. For one right now: `./rebox backup`.

One file holds everything: facts, accounts, personal lists, settings, the server's identity and secrets, and the records the bots fetched. **It is on the same disk as the server**, so copy the folder somewhere else as well, for example nightly from another machine:

```bash
rsync -a you@your-server:rebox/backups/ ~/rebox-backups/
```

### Restore

Over a running server (it asks first, and backs up what is there now):

```bash
./rebox restore backups/rebox-20260101-033000-daily.tar
```

Onto an empty machine:

```bash
curl -fsSL https://raw.githubusercontent.com/mwufi/rebox/main/install.sh | sh -s -- --restore rebox-20260101-033000-daily.tar
```

The old data is replaced only after the backup has been loaded and its counts checked, so a damaged file changes nothing. The restored server is the same server to everyone who had connected to it: their sign-ins and saved lists still work. If its address changed too, run `./rebox up --domain <new address>`.

## Upgrades

```bash
./rebox upgrade             # the newest release
./rebox upgrade v1.2.0      # or a particular one
```

An upgrade makes a backup first. If the new version does not start, or you don't like it, `./rebox rollback` returns to the version and the data from before. In a git clone, check out the version you want and then run `./rebox upgrade`.

## Removing it

`./rebox stop`, then `docker volume ls` shows the volumes that hold the data (`rebox_pgdata`, `rebox_rawdata`, `rebox_caddydata`). Deleting them and the folder deletes the graph for good.
