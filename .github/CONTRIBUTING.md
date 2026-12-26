# Contributing to BeatDock

Thanks for taking the time to contribute! Here are the basics to get you started.

## Getting started

```bash
# Fork the repo then clone your fork
git clone https://github.com/<your-username>/BeatDock.git
cd BeatDock
bun install
```

Copy `.env.example` to `.env` and fill in your Discord bot token. See the [README](../README.md#configuration) for all available options.

You need [Bun](https://bun.sh/) 1.5.0+. `bun start` runs the bot from source. The code is in `src/`, tests sit next to it as `*.test.ts`, and user-facing strings go in `locales/`, where every language needs every key.

## Running it locally

`bun run dev up` starts a development stack that belongs to the checkout you are in, so several clones or `git worktree`s can run side by side without edits. It needs Docker with Compose 2.24.4+.

```bash
bun run dev up              # Lavalink + bgutil, on free 127.0.0.1 ports
bun run dev start           # the bot from source, pointed at them (needs TOKEN in .env)
bun run dev logs lavalink   # any other docker compose command works
bun run dev down -v         # remove the containers, network and volume
```

- `bun run smoke <guild id> <voice channel id>` plays, pauses, seeks and skips on a running bot through its web API and checks each step, so you don't have to click through Discord. It cannot tell whether sound reaches the channel. It needs the bot's `API_TOKEN`, and `API_URL` when the bot is not on `http://127.0.0.1:38417`. It refuses to run while the bot is in a voice channel of that server.
- The compose project is named after the checkout folder and a hash of its path, which keeps containers, network, volume and local image apart.
- `up` picks the ports and keeps them while the containers run. `start` sets `LAVALINK_*`, `BGUTIL_URL`, `API_PORT` and the heartbeat file for the bot, overriding `.env`.
- `bun run dev up --build bot` also builds and runs the bot's container; it reads `.env`.
- Memory limits come from `mem_limit` in `docker-compose.yml`; give any extra container one too.
- Give each running bot its own Discord token: two bots on one token both answer every command.
- On a shared build machine that has the `heavy` job queue, run every heavy job through it: `heavy bun run dev up`, `heavy bun run dev start`, `heavy bun run test`, `heavy bun run build`.

## Pull-request workflow

1. Create a topic branch: `git checkout -b my-fix`.
2. Make your changes, with tests; `bun run typecheck`, `bun lint --type-aware` and `bun run test` must pass. While you work, `bun test --changed` runs only the tests your uncommitted changes reach. The lint rules and their limits are in [`bunfig.toml`](../bunfig.toml); refactor instead of raising a limit or disabling a rule.
3. Commit with a clear message (see below).
4. Push and open a PR against `main`.
5. Fill out the PR template and link any related Issue.

## Commit style

Use the [Conventional Commits](https://www.conventionalcommits.org) standard:

```
feat(player): add seek command
fix(search): handle empty results gracefully
docs: update configuration table
chore: bump the Bun version in Dockerfile
```

## Need help?

Open an [Issue](https://github.com/albertgmz/BeatDock/issues), happy to help.
