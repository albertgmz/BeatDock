# BeatDock

A Discord music bot powered by Lavalink. Simple to deploy, easy to use.

[![License](https://img.shields.io/github/license/albertgmz/BeatDock)](LICENSE)
[![Version](https://img.shields.io/github/v/release/albertgmz/BeatDock?label=version)](https://github.com/albertgmz/BeatDock/releases)
[![Bun](https://img.shields.io/badge/bun-1.4-black)](https://bun.sh/)
[![Docker](https://img.shields.io/badge/docker-ready-blue)](https://github.com/albertgmz/BeatDock/pkgs/container/beatdock)
[![Last Commit](https://img.shields.io/github/last-commit/albertgmz/BeatDock)](https://github.com/albertgmz/BeatDock/commits/main)
[![Issues](https://img.shields.io/github/issues/albertgmz/BeatDock)](https://github.com/albertgmz/BeatDock/issues)
[![CI](https://img.shields.io/github/actions/workflow/status/albertgmz/BeatDock/ci.yml?label=CI)](https://github.com/albertgmz/BeatDock/actions/workflows/ci.yml)
[![Security](https://img.shields.io/github/actions/workflow/status/albertgmz/BeatDock/security.yml?label=security)](https://github.com/albertgmz/BeatDock/actions/workflows/security.yml)
[![Ko-fi](https://img.shields.io/badge/Ko--fi-support-ff5e5b?logo=ko-fi&logoColor=white)](https://ko-fi.com/lazaroagomez)

---

## Table of Contents

- [Features](#features)
- [Quick Start](#quick-start)
- [Commands](#commands)
- [Configuration](#configuration)
- [Web API](#web-api)
- [Managing the Bot](#managing-the-bot)
- [Troubleshooting](#troubleshooting)
- [Built With](#built-with)
- [Contributing](#contributing)
- [Links](#links)
- [License](#license)

## Features

- Play music from YouTube, SoundCloud, Bandcamp, Twitch, and Vimeo
- Optional Spotify support (search and resolve via YouTube)
- Autoplay mode for continuous music playback
- Queue management with shuffle, loop, and play-next
- Interactive search with track selection
- Deploy-time language selection (English, Spanish, Turkish, Italian, Brazilian Portuguese)
- Role-based access control
- Runs entirely in Docker, no host dependencies
- Works without a self-hosted Lavalink server (automatic public server fallback)
- Playback history, 24/7 mode and recovery from Lavalink restarts and stuck tracks
- Optional web API to control the bot from scripts

## Quick Start

### Prerequisites

- A Discord bot token from the [Developer Portal](https://discord.com/developers/applications)
- [Docker](https://docs.docker.com/get-docker/) installed

When creating your bot, enable **all 3 Privileged Gateway Intents** (Presence, Server Members, Message Content).

### Option A: Deploy with Docker (recommended)

Uses the pre-built GHCR image, no cloning needed.

**1. Create a project directory:**

```bash
mkdir beatdock && cd beatdock
```

**2. Create `.env`:**

```env
TOKEN=your_discord_bot_token
```

**3. Download the compose file and the Lavalink config:**

```bash
curl -fsSLO https://raw.githubusercontent.com/albertgmz/BeatDock/v3.0.0/docker-compose.yml
curl -fsSLO https://raw.githubusercontent.com/albertgmz/BeatDock/v3.0.0/application.yml
```

**4. Deploy:**

```bash
docker compose up -d
```

### YouTube poToken auto-refresh

Playing arbitrary (non-music) videos and autoplay/RD-mix recommendations requires YouTube's `WEB` client, which needs a short-lived **poToken**. BeatDock keeps this fully automated and **credential-free** (no Google account, no API key, no manual pasting):

- **`bgutil-provider`** mints a `{poToken, visitorData}` pair on your server's own IP. It is only reachable inside the compose network.
- **The bot** pushes it to Lavalink's `POST /youtube` route (no restart), again every `POT_REFRESH_INTERVAL` seconds (default `1800`) and after a Lavalink restart.

Music keeps working through the `MUSIC`/`ANDROID_VR` clients even if the refresh is temporarily down. Age-restricted videos may still be unavailable.

> **Note:** this only applies to the **self-hosted** stack. If BeatDock connects to public Lavalink nodes (no `LAVALINK_HOST` set), tokens are managed by each node's operator, so `bgutil-provider` is not used and non-music playback depends on the node.

### Option B: Deploy from Source

```bash
git clone https://github.com/albertgmz/BeatDock.git
cd BeatDock
```

Create `.env` with your credentials (see [`.env.example`](.env.example) for all options):

```env
TOKEN=your_discord_bot_token
```

```bash
docker compose up -d --build
```

Without Docker, with [Bun](https://bun.sh/) 1.4.4+ and your own or a public Lavalink: `bun install && bun start`.

### No Self-Hosted Lavalink Required

BeatDock can run **without a self-hosted Lavalink server**. If `LAVALINK_HOST`, `LAVALINK_PORT`, and `LAVALINK_PASSWORD` are not set, the bot automatically fetches free public Lavalink v4 servers and connects to one. User search queries and track requests are sent to the selected public node. Set `PUBLIC_NODE_HOST_ALLOWLIST` if you only trust specific public Lavalink hosts.

On public nodes the [YouTube poToken auto-refresh](#youtube-potoken-auto-refresh) does not apply: each node manages its own tokens, so whether non-music videos and autoplay mixes play depends on that node's setup.

To use public servers, simply comment out the Lavalink variables in your `.env`:

```env
# LAVALINK_HOST=lavalink
# LAVALINK_PORT=2333
# LAVALINK_PASSWORD=youshallnotpass
```

## Commands

| Command | Description |
|---------|-------------|
| `/play <query> [next]` | Play a song (optionally add to front of queue) |
| `/search <query>` | Search and select tracks |
| `/pause` | Pause/resume |
| `/skip` | Skip track |
| `/back` | Previous track |
| `/stop` | Stop and disconnect (in 24/7 mode the bot stays) |
| `/queue` | Show queue |
| `/shuffle` | Shuffle queue |
| `/autoplay` | Toggle autoplay mode |
| `/loop` | Toggle loop mode |
| `/clear` | Clear queue |
| `/volume <1-100>` | Set volume |
| `/lyrics` | Show lyrics for the current song |
| `/filter` | Apply audio effects and EQ presets |
| `/nowplaying` | Current track info |
| `/invite` | Get bot invite link |
| `/about` | Bot info |
| `/history` | Recently played songs |
| `/247 <enabled>` | Keep the bot in voice around the clock (administrators) |
| `/status` | Bot and Lavalink diagnostics (administrators) |

## Configuration

All configuration is done through the `.env` file. Only `TOKEN` is required.

| Variable | Default | Description |
|----------|---------|-------------|
| `TOKEN` | - | Discord bot token (**required**) |
| `SPOTIFY_ENABLED` | `false` | Enable Spotify search support |
| `SPOTIFY_CLIENT_ID` | - | Spotify app client ID |
| `SPOTIFY_CLIENT_SECRET` | - | Spotify app client secret |
| `DEFAULT_LANGUAGE` | `en` | Global bot language for this deployment (`en`, `es`, `tr`, `it`, `pt-BR`) |
| `DEFAULT_VOLUME` | `80` | Default playback volume (0-100) |
| `AUTOPLAY_DEFAULT` | `false` | Enable autoplay by default when music starts |
| `ALLOWED_ROLES` | - | Comma-separated role IDs to restrict access |
| `DEFAULT_SEARCH_PLATFORM` | `ytmsearch` | Default search platform for user queries | 
| `LAVALINK_PASSWORD` | `youshallnotpass` | Lavalink server password |
| `PUBLIC_NODE_HOST_ALLOWLIST` | - | Optional comma-separated host or `*.domain` allowlist for public Lavalink fallback |
| `QUEUE_EMPTY_DESTROY_MS` | `30000` | Disconnect after queue empties (ms) |
| `EMPTY_CHANNEL_DESTROY_MS` | `60000` | Disconnect from empty channel (ms) |
| `AUTOPLAY_TARGET_COUNT` | `25` | Tracks autoplay queues per refill |
| `LAVALINK_HOST`, `LAVALINK_PORT` | - | Your Lavalink server; unset (with the password) uses public nodes |
| `POT_REFRESH_INTERVAL` | `1800` | Seconds between YouTube poToken refreshes (at least 60) |
| `BGUTIL_URL` | `http://bgutil-provider:4416` | poToken provider |
| `DATABASE_PATH` | `data/beatdock.sqlite` | History and 24/7 settings |
| `API_TOKEN` | - | Enables the [web API](#web-api) (at least 32 characters) |
| `API_HOST`, `API_PORT` | `127.0.0.1`, `38417` | Web API address |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn` or `error` |
| `HEALTHCHECK_HEARTBEAT_PATH` | `/tmp/beatdock-alive` | File the container healthcheck reads |

An invalid value stops the bot at startup with a message naming the variable.

## Web API

Set `API_TOKEN` (at least 32 characters, e.g. `openssl rand -hex 32`) to control the bot from scripts. The API is off without it.

> **The token grants full control of the bot in every server and bypasses Discord role checks.** Keep it secret, and put TLS in front of the API before exposing it beyond the machine.

It listens on `API_HOST:API_PORT` (default `127.0.0.1:38417`). With Docker Compose, uncomment the `environment` and `ports` lines of the `bot` service, which publish the port on the host's loopback only. Send the token only as `Authorization: Bearer <token>`; after 5 failed attempts in a minute an address is locked out for 5 minutes.

```bash
curl -H "Authorization: Bearer $API_TOKEN" http://127.0.0.1:38417/api/v1/guilds
curl -H "Authorization: Bearer $API_TOKEN" -d '{"query":"daft punk"}' http://127.0.0.1:38417/api/v1/guilds/GUILD_ID/play
```

| Method | Path (under `/api/v1`) | Body |
|---|---|---|
| GET | `/guilds`, `/status`, `/openapi.json` | |
| GET | `/guilds/{id}/player`, `/queue`, `/history` | |
| POST | `/guilds/{id}/pause`, `/resume`, `/skip`, `/back`, `/stop`, `/shuffle` | |
| POST | `/guilds/{id}/play` | `{"query": "...", "next": false}` |
| POST | `/guilds/{id}/loop` | `{"mode": "off" \| "track" \| "queue"}` |
| POST | `/guilds/{id}/volume` | `{"level": 0-100}` |

`play` adds to a bot that is already in a voice channel (start it with `/play` in Discord), and queues at most 100 tracks of a playlist. Errors are `{"error": {"code": "...", "message": "..."}}`. The full schema is at `/api/v1/openapi.json`.

## Managing the Bot

```bash
docker compose logs -f                              # View logs
docker compose restart                              # Restart
docker compose down                                 # Stop
docker compose pull && docker compose up -d --force-recreate   # Update
```

**Upgrading from 2.x:** first download the new `docker-compose.yml` and `application.yml` (step 3 of the Quick Start, or `git pull`), then run `docker compose pull && docker compose up -d --force-recreate --remove-orphans`. `--remove-orphans` removes the old `pot-refresher` container.

`--force-recreate` is required, not optional: `application.yml` is bind-mounted as a single
file, and Docker binds single files by inode. `docker compose restart` reuses the container,
and a plain `docker compose up -d` only recreates services whose image or compose config
changed - so neither picks up an edited `application.yml`, and Lavalink keeps serving the old
one indefinitely.

On **Portainer**, use **Pull and redeploy** with **Re-pull image and redeploy** enabled; that
is the only stack action that recreates every container and remounts the bind against the
freshly cloned repository. If you use GitOps auto-updates, enable **Force redeployment** too,
otherwise config-only changes will never reach the container.

## Troubleshooting

### All YouTube tracks fail to play

YouTube periodically blocks the clients Lavalink uses. Check which clients loaded and whether
they are being blocked:

```bash
docker compose logs lavalink | grep -i "YouTube source initialised with clients"
docker compose logs lavalink | grep -iE "AllClientsFailedException|Sign in to confirm|requires login"
```

If the client list does not match [`application.yml`](application.yml), the container is still
running an old config - recreate it (see [Managing the Bot](#managing-the-bot)):

```bash
docker compose up -d --force-recreate lavalink
```

Note that `MUSIC` initialises under the name `WEB_REMIX`; that is expected, not drift.

To keep the bot usable while waiting on an upstream fix, switch the default source to
SoundCloud in `.env` and restart the bot:

```env
DEFAULT_SEARCH_PLATFORM=scsearch
```

```bash
docker compose restart bot
```

Autoplay is YouTube-only and stays idle while SoundCloud is the default source.

### A video plays an English AI dub instead of its original audio

YouTube attaches auto-dubbed audio tracks to some spoken videos (podcasts, vlogs, Shorts) and
marks the track in the requester's language as the default. Lavalink's `youtube-plugin` sends no
language, so YouTube picks English, and the plugin only ever plays the default track. Music is
not affected. The bug is upstream, in `youtube-plugin`; until a fix is released there, you can
run a patched build. See [#160](https://github.com/albertgmz/BeatDock/issues/160) for the root
cause and the patch, which makes the plugin prefer the track YouTube labels "original".

1. Build the patched plugin with JDK 17 or 21 (the project's Gradle 8.10 does not run on newer
   JDKs). Save the diff
   from #160 as `dub.patch`, then:

   ```bash
   git clone https://github.com/lavalink-devs/youtube-source.git
   cd youtube-source
   git checkout 7e11ffa8e378047f92cf6f61306be769d3bddb80
   git apply ../dub.patch
   ./gradlew :plugin:jar
   ```

   Leave the patch uncommitted: the jar then reports the pinned version, and the startup plugin
   check stays quiet.

2. Copy the plugins your stack already uses into a `lavalink-plugins/` folder next to
   `docker-compose.yml`, then replace the YouTube one with your build:

   ```bash
   docker compose cp lavalink:/opt/Lavalink/plugins/. lavalink-plugins/
   cp youtube-source/plugin/build/libs/youtube-plugin-7e11ffa8e378047f92cf6f61306be769d3bddb80.jar lavalink-plugins/
   ```

   The folder and jars must be readable by the container's non-root user (default `755`/`644`
   permissions are fine).

3. In `application.yml`, delete the whole `lavalink.plugins:` block so Lavalink uses the jars in
   the folder as they are. Otherwise, when a later BeatDock release bumps the pin, Lavalink tries
   to replace the patched jar: on the read-only mount below it fails to start.

4. Mount the whole folder, read-only, on the `lavalink` service. With the plugins block gone,
   Lavalink downloads nothing, so the other plugins have to be in the folder too.

   ```yaml
       volumes:
         - ./application.yml:/opt/Lavalink/application.yml:ro
         - ./lavalink-plugins:/opt/Lavalink/plugins:ro
   ```

5. Recreate Lavalink (see [Managing the Bot](#managing-the-bot)). On Portainer, use an absolute
   host path for the plugins folder instead of `./lavalink-plugins`. If the stack deploys from
   this repository, make the edits from steps 3 and 4 in a fork and deploy from that, since
   **Pull and redeploy** replaces local edits with the repository's files.

Undo these steps once a `youtube-plugin` release carries the fix, since the manual setup also
opts you out of the plugin pins that future BeatDock releases ship.

### Audio not working on Raspberry Pi

Raspberry Pi 5 (Debian 13) may use a 16KB memory page size, which is incompatible with Lavalink's DAVE encryption library. Check with:

```bash
getconf PAGE_SIZE
```

If the result is not `4096`, add `kernel=kernel8.img` under the `[all]` section in `/boot/firmware/config.txt`, then reboot and restart the containers. See [#109](https://github.com/albertgmz/BeatDock/issues/109) for details.

## Built With

- [discord.js](https://discord.js.org/) - Discord API client
- [Lavalink](https://github.com/lavalink-devs/Lavalink) - Audio player server
- [lavalink-client](https://github.com/Tomato6966/lavalink-client) - Lavalink client library
- [Bun](https://bun.sh/) - Runtime, tests and compiler
- [TypeScript](https://www.typescriptlang.org/) - Language
- [Docker](https://www.docker.com/) - Containerized deployment

## Contributing

Contributions are welcome. Bug fixes, new features, translations, docs - all good. Check the guide below to get started.

See [CONTRIBUTING.md](.github/CONTRIBUTING.md) for setup instructions and guidelines.

## Links

- [Website](https://albertgmz.github.io/BeatDock)
- [Issues](https://github.com/albertgmz/BeatDock/issues)
- [Changelog](CHANGELOG.md)

## License

[Apache-2.0](LICENSE)
