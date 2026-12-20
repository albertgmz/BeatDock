# BeatDock

Self-hosted Discord music bot: TypeScript (strict) on Bun 1.4.4, discord.js 14 and lavalink-client. Ships as one compiled binary in an Alpine image. There is no Node.js runtime.

## Commands

| Command | What it does |
|---|---|
| `bun install` | Install dependencies (`bun.lock` is committed) |
| `bun start` | Run from source; Bun loads `.env` |
| `bun test` | All tests |
| `bun run lint` | ESLint, including `complexity: 10` and cognitive complexity 15 |
| `bun run typecheck` | `tsc --noEmit` |
| `bun run build` | Compile to `dist/beatdock` (add `--target=bun-linux-x64-musl` or `-arm64-musl`) |

## Layout

- `src/index.ts`: startup and shutdown. `src/config.ts`: every environment variable.
- `src/commands/`, `src/events/`, `src/interactions/`: static registries in their `index.ts`; nothing is loaded from disk at runtime.
- `src/player/`: playback rules. `actions.ts` is shared by slash commands, buttons and the web API; never copy a rule elsewhere.
- `src/api/`: web API. `routes.ts` drives routing, body validation and the OpenAPI document.
- `src/lavalink/`: node connection, restart recovery, public-node fallback, plugin version check, poToken refresher.
- `src/discord/`: Discord-facing helpers. `src/guards/`: SSRF and query checks. `src/history/`, `src/settings/`: `bun:sqlite` stores.
- `locales/`: en, es, tr, it, pt-BR, imported statically by `src/i18n.ts`. Command replies go through it and every locale has every key; new user-facing strings must too (`/about` and the `/filter` menu are still English only).
- `application.yml` (Lavalink), `docker-compose.yml`, `Dockerfile`, `docs/` (static landing page, GitHub Pages).

## Conventions

- Tests sit next to the code as `*.test.ts`. Mock only at system boundaries; `src/testing/fakeLavalink.ts` is the Lavalink one.
- Do not raise lint thresholds or suppress rules inline; refactor.
- Plugin pins in `application.yml` must match `EXPECTED_PLUGINS` in `src/lavalink/pluginCheck.ts`.
- Do not recreate the local Lavalink node on disconnect: lavalink-client reconnects, and `lavalink/recovery.ts` restores the players.
- `bun build --compile` cannot read source files at runtime: import assets statically.
- CI: `.github/workflows/`. Releases bump `package.json` and `CHANGELOG.md`.
