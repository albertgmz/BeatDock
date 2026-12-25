<p align="center">
  <a href="https://albertgmz.github.io/BeatDock/"><img src="docs/assets/mascot/hero.webp" width="240" alt="The BeatDock mascot, a violet robot with teal headphones, waving"></a>
</p>

<h1 align="center">BeatDock</h1>

<p align="center"><strong>The music bot you host yourself.</strong><br>
<a href="https://albertgmz.github.io/BeatDock/">Website</a> · <a href="#quick-start">Deploy in 60 seconds</a> · <a href="CHANGELOG.md">Changelog</a></p>

[![License](https://img.shields.io/github/license/albertgmz/BeatDock)](LICENSE)
[![Version](https://img.shields.io/github/v/release/albertgmz/BeatDock?label=version)](https://github.com/albertgmz/BeatDock/releases)
[![Bun](https://img.shields.io/badge/bun-1.5-black)](https://bun.sh/)
[![Docker](https://img.shields.io/badge/docker-ready-blue)](https://github.com/albertgmz/BeatDock/pkgs/container/beatdock)
[![Last Commit](https://img.shields.io/github/last-commit/albertgmz/BeatDock)](https://github.com/albertgmz/BeatDock/commits/main)
[![Issues](https://img.shields.io/github/issues/albertgmz/BeatDock)](https://github.com/albertgmz/BeatDock/issues)
[![CI](https://img.shields.io/github/actions/workflow/status/albertgmz/BeatDock/ci.yml?label=CI)](https://github.com/albertgmz/BeatDock/actions/workflows/ci.yml)
[![Security](https://img.shields.io/github/actions/workflow/status/albertgmz/BeatDock/security.yml?label=security)](https://github.com/albertgmz/BeatDock/actions/workflows/security.yml)
[![Ko-fi](https://img.shields.io/badge/Ko--fi-support-ff5e5b?logo=ko-fi&logoColor=white)](https://ko-fi.com/lazaroagomez)

BeatDock is a self-hosted Discord music bot powered by Lavalink. Turn on `/247` and it stays in voice around the clock. It reconnects and resumes the music after Lavalink restarts. The whole bot is one binary compiled with Bun.

It plays from YouTube, SoundCloud, Bandcamp and Twitch, and resolves Spotify links through YouTube if you add a Spotify app key (optional).

## Table of Contents

- [What's new in 3.0](#whats-new-in-30)
- [Quick Start](#quick-start)
- [Configuration](#configuration)
- [Commands](#commands)
- [Web API](#web-api)
- [Web control panel](#web-control-panel)
- [MCP server and agent skill](#mcp-server-and-agent-skill)
- [Upgrading from 2.x](#upgrading-from-2x)
- [FAQ](#faq)
- [Managing the Bot](#managing-the-bot)
- [Troubleshooting](#troubleshooting)
- [Contributing](#contributing)
- [License](#license)

## What's new in 3.0

- Rewritten in TypeScript on Bun: one compiled binary, no Node.js in the image
- `/247` keeps the bot in its voice channel, `/history` lists recently played songs, `/status` shows bot, Lavalink and poToken diagnostics
- Reconnects and resumes after Lavalink restarts or freezes; a watchdog unsticks hung playback
- Optional [web API](#web-api) with an OpenAPI document
- The bot refreshes YouTube's poToken itself; the `pot-refresher` container is gone
- Links pasted without `https://` work
- An invalid setting stops the bot at startup and names the variable
- Fixes a remote code execution vulnerability in the bgutil provider; Lavalink no longer logs the poToken

Everything from 2.x is still there: autoplay, shuffle and loop, interactive search, lyrics, audio filters, role-based access, translations and the public Lavalink fallback. See the [changelog](CHANGELOG.md) for the full list.

## Quick Start

You need [Docker](https://docs.docker.com/get-docker/) and a bot token from the [Developer Portal](https://discord.com/developers/applications). In the bot's settings, enable **all 3 Privileged Gateway Intents** (Presence, Server Members, Message Content).

### Deploy in 60 seconds

Uses the pre-built image, no cloning needed.

```bash
mkdir beatdock && cd beatdock
cat > .env <<'EOF'
TOKEN=your_discord_bot_token
LAVALINK_HOST=lavalink
LAVALINK_PORT=2333
LAVALINK_PASSWORD=youshallnotpass
EOF
curl -fsSLO https://raw.githubusercontent.com/albertgmz/BeatDock/v3.0.1/docker-compose.yml
curl -fsSLO https://raw.githubusercontent.com/albertgmz/BeatDock/v3.0.1/application.yml
docker compose up -d
```

### Build the image yourself

```bash
git clone https://github.com/albertgmz/BeatDock.git
cd BeatDock
# create .env as above
docker compose up -d --build
```

### From source, without Docker

With [Bun](https://bun.sh/) 1.5.0+ and your own or a public Lavalink: `bun install && bun start`. See [`.env.example`](.env.example) for all options.

### No Self-Hosted Lavalink Required

BeatDock can run **without a self-hosted Lavalink server**. If `LAVALINK_HOST`, `LAVALINK_PORT`, and `LAVALINK_PASSWORD` are not set, the bot automatically fetches free public Lavalink v4 servers and connects to one. User search queries and track requests are sent to the selected public node. Set `PUBLIC_NODE_HOST_ALLOWLIST` if you only trust specific public Lavalink hosts.

On public nodes the [YouTube poToken auto-refresh](#youtube-potoken-auto-refresh) does not apply: each node manages its own tokens, so whether non-music videos and autoplay mixes play depends on that node's setup.

To use your own Lavalink, set all three variables in `.env` (with the compose stack: `lavalink`, `2333`, `youshallnotpass`). To use public servers, leave them out or comment them out:

```env
# LAVALINK_HOST=lavalink
# LAVALINK_PORT=2333
# LAVALINK_PASSWORD=youshallnotpass
```

### YouTube poToken auto-refresh

Playing arbitrary (non-music) videos and autoplay/RD-mix recommendations requires YouTube's `WEB` client, which needs a short-lived **poToken**. BeatDock keeps this fully automated and **credential-free** (no Google account, no API key, no manual pasting):

- **`bgutil-provider`** mints a `{poToken, visitorData}` pair on your server's own IP. It is only reachable inside the compose network.
- **The bot** pushes it to Lavalink's `POST /youtube` route (no restart), again every `POT_REFRESH_INTERVAL` seconds (default `1800`) and after a Lavalink restart.

Music keeps working through the `MUSIC`/`ANDROID_VR` clients even if the refresh is temporarily down. Age-restricted videos may still be unavailable.

> **Note:** this only applies to the **self-hosted** stack. If BeatDock connects to public Lavalink nodes (no `LAVALINK_HOST` set), tokens are managed by each node's operator, so `bgutil-provider` is not used and non-music playback depends on the node.

## Configuration

All configuration is done through the `.env` file. Only `TOKEN` is required.

| Variable | Default | Description |
|----------|---------|-------------|
| `TOKEN` | - | Discord bot token (**required**) |
| `SPOTIFY_ENABLED` | `false` | Enable Spotify links (read by the compose Lavalink) |
| `SPOTIFY_CLIENT_ID` | - | Spotify app client ID |
| `SPOTIFY_CLIENT_SECRET` | - | Spotify app client secret |
| `DEFAULT_LANGUAGE` | `en` | Global bot language for this deployment (`en`, `es`, `tr`, `it`, `pt-BR`) |
| `DEFAULT_VOLUME` | `80` | Default playback volume (0-100) |
| `AUTOPLAY_DEFAULT` | `false` | Enable autoplay by default when music starts |
| `ALLOWED_ROLES` | - | Comma-separated role IDs to restrict access |
| `DEFAULT_SEARCH_PLATFORM` | `ytmsearch` | Default search platform for user queries | 
| `LAVALINK_PASSWORD` | - | Lavalink server password (the compose Lavalink defaults to `youshallnotpass`) |
| `PUBLIC_NODE_HOST_ALLOWLIST` | - | Optional comma-separated host or `*.domain` allowlist for public Lavalink fallback |
| `QUEUE_EMPTY_DESTROY_MS` | `30000` | Disconnect after queue empties (ms) |
| `EMPTY_CHANNEL_DESTROY_MS` | `60000` | Disconnect from empty channel (ms) |
| `AUTOPLAY_TARGET_COUNT` | `25` | Tracks autoplay queues per refill |
| `LAVALINK_HOST`, `LAVALINK_PORT` | - | Your Lavalink server (`lavalink`, `2333` with the compose stack). Unless host, port and password are all set, the bot uses public nodes |
| `POT_REFRESH_INTERVAL` | `1800` | Seconds between YouTube poToken refreshes (at least 60) |
| `BGUTIL_URL` | `http://bgutil-provider:4416` | poToken provider |
| `DATABASE_PATH` | `data/beatdock.sqlite` | History and 24/7 settings |
| `API_TOKEN` | - | Enables the [web API](#web-api), the [control panel](#web-control-panel) and the [MCP server](#mcp-server-and-agent-skill) (at least 32 characters) |
| `API_HOST`, `API_PORT` | `127.0.0.1`, `38417` | Address of the web API, control panel and MCP server |
| `DEV_GUILD_ID` | - | Development only: register commands to this server instead of globally |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn` or `error` |
| `HEALTHCHECK_HEARTBEAT_PATH` | `/tmp/beatdock-alive` | File the container healthcheck reads |

An invalid value stops the bot at startup with a message naming the variable.

## Commands

### Play

| Command | Description |
|---------|-------------|
| `/play <query> [next]` | Play a song; `next` puts it at the front of the queue |
| `/search <query>` | Search and pick tracks |
| `/pause` | Pause or resume |
| `/skip` | Skip the current track |
| `/back` | Previous track |
| `/stop` | Stop and disconnect (in 24/7 mode the bot stays) |

### Queue

| Command | Description |
|---------|-------------|
| `/queue` | Show the queue |
| `/shuffle` | Shuffle the queue |
| `/loop` | Toggle loop mode |
| `/autoplay` | Toggle autoplay |
| `/clear` | Clear the queue |
| `/history` **(new)** | Recently played songs |

### Sound

| Command | Description |
|---------|-------------|
| `/volume <level>` | Set the volume (1-100) |
| `/filter` | Audio effects and EQ presets |
| `/lyrics` | Lyrics for the current song |
| `/nowplaying` | Current track info |

### Server

| Command | Description |
|---------|-------------|
| `/247 <enabled>` **(new)** | Keep the bot in voice around the clock (**administrators only**) |
| `/status` **(new)** | Bot and Lavalink diagnostics (**open to every member**) |
| `/invite` | Get the invite link |
| `/about` | Bot info |

If `ALLOWED_ROLES` is set, only those roles and administrators can use the bot.

## Web API

Set `API_TOKEN` (at least 32 characters, e.g. `openssl rand -hex 32`) to control the bot from scripts, the [control panel](#web-control-panel) or an [MCP client](#mcp-server-and-agent-skill). All three are off without it.

> **The token grants full control of the bot in every server and bypasses Discord role checks.** Keep it secret, and put TLS in front of the API before exposing it beyond the machine.

It listens on `API_HOST:API_PORT` (default `127.0.0.1:38417`). With Docker Compose, uncomment the `environment` and `ports` lines of the `bot` service, which publish the port on the host's loopback only. Send the token only as `Authorization: Bearer <token>`; after 5 failed attempts in a minute an address is locked out for 5 minutes.

```bash
curl -H "Authorization: Bearer $API_TOKEN" http://127.0.0.1:38417/api/v1/guilds
curl -H "Authorization: Bearer $API_TOKEN" -d '{"query":"daft punk"}' http://127.0.0.1:38417/api/v1/guilds/GUILD_ID/play
# If the bot is not in voice yet, pick a channel for it to join:
curl -H "Authorization: Bearer $API_TOKEN" http://127.0.0.1:38417/api/v1/guilds/GUILD_ID/channels
curl -H "Authorization: Bearer $API_TOKEN" -d '{"query":"daft punk","channelId":"CHANNEL_ID"}' http://127.0.0.1:38417/api/v1/guilds/GUILD_ID/play
```

| Method | Path (under `/api/v1`) | Body |
|---|---|---|
| GET | `/guilds`, `/live`, `/status`, `/openapi.json` | |
| GET | `/guilds/{id}/channels`, `/player`, `/queue`, `/history` | |
| POST | `/guilds/{id}/pause`, `/resume`, `/skip`, `/back`, `/stop`, `/shuffle`, `/clear` | |
| POST | `/guilds/{id}/play` | `{"query": "...", "next": false, "channelId": "..."}` (only `query` is required) |
| POST | `/guilds/{id}/loop` | `{"mode": "off" \| "track" \| "queue"}` |
| POST | `/guilds/{id}/volume` | `{"level": 0-100}` |
| POST | `/guilds/{id}/autoplay` | `{"enabled": true \| false}` |
| POST | `/guilds/{id}/jump` | `{"index": 0}` (zero-based position in `/queue`) |

`play` queues at most 100 tracks of a playlist. If the bot is not in voice, `channelId` is required and the bot joins that channel; if it is already in another channel, the request is refused with `OTHER_VOICE_CHANNEL`.

`/guilds` includes each server's `iconUrl` and the `voiceChannelId` the bot is in, `/channels` lists the voice channels the bot can see with `listeners`, `full` and `joinable`, and tracks in `/player` and `/queue` have an `artworkUrl`. `iconUrl`, `voiceChannelId` and `artworkUrl` can be `null`.

`/live` lists one room per server with a current track, playing or paused: the track, its position, the voice channel and the `listeners` in it, each with `id`, `name`, `avatarUrl` and `deaf`. Bots are left out.

Errors are `{"error": {"code": "...", "message": "..."}}`. The full schema is at `/api/v1/openapi.json`.

## Web control panel

With `API_TOKEN` set, the bot also serves a control panel at `http://API_HOST:API_PORT/` (default <http://127.0.0.1:38417/>). Open it and enter the token. It has two views, and the address keeps the one you are in.

- **Live:** a card for each server with music, with the cover, the track, its progress and who is listening. It refreshes every second while the page is visible. Open a card to control that server, or start music in a quiet one.
- **Panel:** everything below.

In the Panel view:

- **Play:** pick a server and a voice channel, then search or paste a link. The bot joins the channel if it is not in voice yet; it never moves out of another one.
- **Player:** previous, pause, skip, shuffle, loop, volume, autoplay, clear and stop, plus the full queue with a jump button per track and the names of the people in the channel.
- **Server and bot:** recently played songs, and the bot, Lavalink, plugin and poToken diagnostics of `/status`.
- **Display:** English, Spanish, Turkish, Italian and Brazilian Portuguese, switchable on the page; light, dark or system theme. If the bot stops answering, the panel keeps the last known state and reconnects by itself. Animations follow the reduced motion setting of your system.

The panel sends the token only in the `Authorization` header. The browser keeps it for the current tab, or until you sign out if you choose "Remember me on this device".

With Docker Compose, uncomment these lines of the `bot` service in `docker-compose.yml` and run `docker compose up -d`:

```yaml
    environment:
      - API_HOST=0.0.0.0
    ports:
      - "127.0.0.1:38417:38417"
```

Keep the `127.0.0.1` prefix, which makes the port reachable only from the host. To use the panel from elsewhere, put a reverse proxy with TLS in front of it. The page itself (`/`, `/panel.css`, `/panel.js`, `/live.js`, `/effects.js`, `/shared.js`) loads without the token and holds no data. Other paths outside `/api/v1` and `/mcp` answer 404 and do not count toward the lockout.

## MCP server and agent skill

The same port serves a [Model Context Protocol](https://modelcontextprotocol.io/) endpoint at `/mcp`, so MCP clients can read and control the bot. It uses the same token and lockout as the web API.

> **An MCP client with the token has full control of the bot in every server.** Use the endpoint over loopback or behind TLS.

Most clients take a configuration like this one. The token comes from an environment variable here; if your client does not expand variables, use its own way to store secrets, and never commit the token.

```json
{
  "mcpServers": {
    "beatdock": {
      "type": "http",
      "url": "http://127.0.0.1:38417/mcp",
      "headers": {
        "Authorization": "Bearer ${BEATDOCK_API_TOKEN}"
      }
    }
  }
}
```

| Tools | Names |
|---|---|
| Read | `list_guilds`, `get_status`, `list_channels`, `get_player`, `get_queue`, `get_history` |
| Control | `play`, `pause`, `resume`, `skip`, `back`, `stop`, `shuffle`, `set_loop`, `set_volume`, `clear_queue`, `set_autoplay`, `jump_to` |

The transport is stateless Streamable HTTP: one JSON-RPC message per `POST`, no sessions, and `GET` or `DELETE` answer 405. Supported protocol versions are `2025-06-18`, `2025-03-26` and `2024-11-05`. A request with an `Origin` header from another site is refused with 403.

[`skills/beatdock/SKILL.md`](skills/beatdock/SKILL.md) is an agent skill that explains the tools, common tasks and when to ask before acting. To use it, copy the `skills/beatdock` folder into your agent client's skills folder and configure the MCP server as above.

## Upgrading from 2.x

1. Get the new `docker-compose.yml` and `application.yml` together with the image (download them as in the [Quick Start](#quick-start), or switch your clone and `git pull`).
2. Run `docker compose pull && docker compose up -d --force-recreate --remove-orphans` (building from source: `docker compose up -d --build --force-recreate --remove-orphans`). `--remove-orphans` removes the old `pot-refresher` container.
3. Check your `.env`: invalid values now stop the bot, and the old `LAVALINK_*` retry settings are gone. The [changelog](CHANGELOG.md) lists them.

## FAQ

**Is there a public BeatDock I can just invite?** No. You run your own copy with your own bot token.

**Do I need my own Lavalink server?** No. Without the Lavalink variables the bot uses a [public node](#no-self-hosted-lavalink-required).

**Does YouTube need a Google account or an API key?** No. With your own Lavalink the bot [refreshes the poToken itself](#youtube-potoken-auto-refresh).

**Which languages does it speak?** English, Spanish, Turkish, Italian and Brazilian Portuguese, set per deployment with `DEFAULT_LANGUAGE`. `/about` and the `/filter` menu are English only.

**Can I control it without opening Discord?** Yes, with the [web control panel](#web-control-panel), the [web API](#web-api) or an [MCP client](#mcp-server-and-agent-skill). All of them need `API_TOKEN`.

## Managing the Bot

```bash
docker compose logs -f                              # View logs
docker compose restart                              # Restart
docker compose down                                 # Stop
docker compose pull && docker compose up -d --force-recreate   # Update
```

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
- [Bun](https://bun.sh/) - Runtime, tests, compiler, type checker and linter
- [TypeScript](https://www.typescriptlang.org/) - Language
- [Docker](https://www.docker.com/) - Containerized deployment

## Contributing

Contributions are welcome: bug fixes, features, translations and docs. See [CONTRIBUTING.md](.github/CONTRIBUTING.md). Questions and bug reports go to [Issues](https://github.com/albertgmz/BeatDock/issues).

Checks need only [Bun](https://bun.sh/) 1.5.0+:

```bash
bun run typecheck      # type check, bot and control panel
bun lint --type-aware  # lint
bun test               # tests
```

`bun run dev up` starts a local stack with its own ports and containers per checkout; see [Running it locally](.github/CONTRIBUTING.md#running-it-locally).

Bun's own type checker and linter replace `tsc` and ESLint, so neither is installed. The rules live in [`bunfig.toml`](bunfig.toml): the ESLint and typescript-eslint type-checked recommended rules, plus these limits:

| Rule | Limit |
|---|---|
| `complexity` | 10 |
| `max-depth` | 3 |
| `max-nested-callbacks` | 3 |
| `max-params` | 4 |
| `max-lines-per-function` | 60, not counting blank lines and comments |

## License

[Apache-2.0](LICENSE)
