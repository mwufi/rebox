# Your agent sessions in a graph

`rebox-client` runs on your own computer. It reads the logs that Claude Code and Codex keep there and tells a Rebox server which sessions there were, what they worked on and how they connect. The graph follows within seconds while an agent works.

## Set up

You need Node 22 or newer, and an account on a Rebox server. A new graph also needs a template first; Blank is fine.

```bash
curl -fsSLO https://graph.example.org/rebox-client.mjs   # your own server has it
node rebox-client.mjs connect https://graph.example.org  # asks for a key
node rebox-client.mjs preview                            # what it would send; sends nothing
node rebox-client.mjs start                              # keeps going in the background
```

From a clone of this repository, build it with `pnpm install && pnpm --filter @rebox/client build` and run `apps/client/dist/rebox-client.mjs`.

`connect` takes an app key made for the source `sessions`, or your account token. With an account token it makes an app key that can write sessions and nothing else, keeps that, and forgets the token. The first person to connect must be a steward or owner, because the client then adds its kinds and fields to the graph.

Every command below starts with `node rebox-client.mjs`, or the path to where you put that file.

| Command | What it does |
| --- | --- |
| `preview [--json]` | shows what would be sent; `--json` shows every field |
| `sync` | sends what is new, once |
| `start`, `stop` | runs in the background with launchd (macOS) or systemd (Linux), also after a restart |
| `run` | the same in this window |
| `status` | what is connected, running and shared |
| `share` | who sees what, below |
| `titles names\|prompts` | what to call a session that has no name, below |
| `disconnect [--keep]` | removes everything this computer sent, or keeps it, and forgets the key |

## Who sees it

Only you, until you say otherwise.

```bash
node rebox-client.mjs share mwufi/rebox team      # you and your team see this repo's sessions
node rebox-client.mjs share ~/Work off            # nothing in this folder is sent
node rebox-client.mjs share --default off         # send only what has a rule
```

- Sharing needs an app key with `team`, so connect with `--team`, and the role editor. "Your team" is every editor, steward and owner of the graph.
- A rule for a repo comes first, then the closest folder, then the default. When a repo is checked out in several places, the narrowest answer counts.
- A session belongs to the project it ran in. One the team sees never names a project the team does not see, and a project that is off is named nowhere: files changed there, and pull requests to it, are left out.
- A change applies at once while the client runs, also to what was sent before.

## What is sent

| Entry | Facts |
| --- | --- |
| Session | name, agent, start, last activity, model, branch, number of prompts, names of changed files (at most 100), pull requests it opened, the session it continues |
| Project | name, its repo and, for you alone, its folder |
| Repo, pull request | name and address |

What you and the agent wrote, code, command output and files outside a project stay on your computer. Text that looks like a key or password is taken out of names and paths. A session's name is the one you or the agent gave it, and it says what the session was about, so look at `preview` before you share a project. A session without a name is called after its agent, project and time. `titles prompts` uses the first words of its first prompt instead, which can say more than you want others to read.

## How it works

- Logs are read from `~/.claude/projects` and `~/.codex/sessions`, or where `CLAUDE_CONFIG_DIR` and `CODEX_HOME` point. For more accounts, add their folders to `folders` in the settings: `{"claude": ["~/.claude-work/projects"], "codex": []}`.
- A project is a git repository, known by its remote address, so worktrees, second clones and teammates' copies are one project. A folder without git is a project of its own on that computer.
- The work of subagents counts towards their session.
- It remembers how far it read each log and what the server has, and sends only the difference. A session stays in the graph after its log is deleted.
- When the server is away it waits and catches up.
- Settings are in `~/.config/rebox-client`, what it remembers in `~/.local/state/rebox-client`. Both can be read by you only. The key is refused to an address without HTTPS, except on the same computer or with `--insecure`.

It uses only the public [protocol](PROTOCOL.md): `/v0/vocabulary` and `/v0/sync`. To send something else, such as notes or tickets, write another client the same way. `apps/client/src/api.ts` has the calls.
