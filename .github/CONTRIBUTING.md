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

## Pull-request workflow

1. Create a topic branch: `git checkout -b my-fix`.
2. Make your changes, with tests; `bun run typecheck` (`bun check`, plus the web panel's browser code against the DOM), `bun lint --type-aware` and `bun test` must pass. The lint rules and their limits are in [`bunfig.toml`](../bunfig.toml); refactor instead of raising a limit or disabling a rule.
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
