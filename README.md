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

- [What's new in 3.2](#whats-new-in-32)
- [What's new in 3.1](#whats-new-in-31)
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

## What's new in 3.2

- `/remove` and `/move` to tidy up the queue, `/seek` to go to a point of the song, and `/help` with the list of commands
- `/play` suggests songs while you type
- A song name with no results is also looked for on YouTube Music and SoundCloud
- [Vote to skip](#vote-to-skip) when 3 or more people are listening (optional)
- Messages, the control panel, the web API and the MCP server show your bot's own name, and `HIDE_PROJECT_LINKS=true` removes the GitHub buttons
- The buttons have their own icons, which the bot uploads to its Discord application by itself
- Fixes a way around the address checks with links behind a search prefix. Update if other people can use your bot

Most of this started in [ar2hh](https://github.com/ar2hh)'s fork. Thank you!

## What's new in 3.1

- [Web control panel](#web-control-panel): what plays in every server, the queue, the history and the statistics of the last 30 days, on a computer or a phone
- [MCP server and agent skill](#mcp-server-and-agent-skill), to control the bot from an AI app
- `/radio` keeps a mood going with songs like the current one, or like the one you name
- Move to an exact point of the song from the panel, the web API or an MCP client
- The current song as the [status of the voice channel](#voice-channel-status) (optional)
- [SponsorBlock](#sponsorblock) skips sponsors in YouTube videos (optional)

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
curl -fsSLO https://raw.githubusercontent.com/albertgmz/BeatDock/v3.2.0/docker-compose.yml
curl -fsSLO https://raw.githubusercontent.com/albertgmz/BeatDock/v3.2.0/application.yml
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
| `VOICE_CHANNEL_STATUS` | `false` | Show the current song as the [status of the voice channel](#voice-channel-status) |
| `VOTE_SKIP` | `false` | With 3 or more listeners, [half of them must agree](#vote-to-skip) to skip or stop |
| `SPONSORBLOCK_ENABLED` | `false` | Skip sponsors in YouTube videos with [SponsorBlock](#sponsorblock) |
| `HIDE_PROJECT_LINKS` | `false` | Remove the GitHub buttons from `/about` and the welcome message |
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

### Voice channel status

With `VOICE_CHANNEL_STATUS=true` the voice channel shows `🎵 Title - Artist` under its name while a song plays. The bot needs the **Set Voice Channel Status** permission. The link of `/invite` asks for it since 3.1.1; in a server where the bot already was, give the permission to its role or open the link again. After someone moves or kicks the bot out of the channel, the old status can stay there unless the bot also has the **Manage Channels** permission. If the bot stops suddenly, the status it left is cleared the next time it starts or joins that channel.

### Vote to skip

With `VOTE_SKIP=true` and 3 or more people listening, `/skip`, `/stop` and their buttons count as votes, and half of the listeners must agree. Administrators and whoever added the current song decide alone. Until then, other people cannot use `/back`, `/seek` or jump in the queue either. The web API, the control panel and the MCP server do not vote.

### SponsorBlock

With `SPONSORBLOCK_ENABLED=true` the bot skips the sponsor, self-promotion, interaction reminder and non-music parts of YouTube videos, as marked by the [SponsorBlock](https://sponsor.ajay.app) community. Lavalink asks the SponsorBlock server about each video it plays.

The Lavalink of the compose stack already has the [plugin](https://github.com/topi314/SponsorBlock-Plugin). A public node may not have it: then the log says so and nothing is skipped.

## Commands

### Play

| Command | Description |
|---------|-------------|
| `/play <query> [next]` | Play a song, with suggestions while you type; `next` puts it at the front of the queue |
| `/radio [song]` **(new)** | Queue songs like the current one, or like the one you name, and keep going with autoplay |
| `/search <query>` | Search and pick tracks |
| `/pause` | Pause or resume |
| `/skip` | Skip the current track |
| `/back` | Previous track |
| `/seek <position>` **(new)** | Go to a point of the song, such as `1:30`, `90` or `1m30s` |
| `/stop` | Stop and disconnect (in 24/7 mode the bot stays) |

### Queue

| Command | Description |
|---------|-------------|
| `/queue` | Show the queue |
| `/remove <position>` **(new)** | Remove a song from the queue |
| `/move <from> <to>` **(new)** | Move a song to another place in the queue |
| `/shuffle` | Shuffle the queue |
| `/loop` | Toggle loop mode |
| `/autoplay` | Toggle autoplay |
| `/clear` | Clear the queue |
| `/history` | Recently played songs |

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
| `/help` **(new)** | List of commands |
| `/247 <enabled>` | Keep the bot in voice around the clock (**administrators only**) |
| `/status` | Bot and Lavalink diagnostics (**open to every member**) |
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
| GET | `/guilds`, `/channels`, `/live`, `/stats`, `/status`, `/openapi.json` | |
| GET | `/guilds/{id}/channels`, `/player`, `/queue`, `/history`, `/stats` | |
| POST | `/guilds/{id}/pause`, `/resume`, `/skip`, `/back`, `/stop`, `/shuffle`, `/clear`, `/radio` | |
| POST | `/guilds/{id}/play` | `{"query": "...", "next": false, "channelId": "..."}` (only `query` is required) |
| POST | `/guilds/{id}/loop` | `{"mode": "off" \| "track" \| "queue"}` |
| POST | `/guilds/{id}/volume` | `{"level": 0-100}` |
| POST | `/guilds/{id}/autoplay` | `{"enabled": true \| false}` |
| POST | `/guilds/{id}/jump` | `{"index": 0}` (zero-based position in `/queue`) |
| POST | `/guilds/{id}/seek` | `{"positionMs": 90000}` (point of the current track, in milliseconds; an optional `trackUri` moves it only if that is still the current track) |

`play` queues at most 100 tracks of a playlist. If the bot is not in voice, `channelId` is required and the bot joins that channel; if it is already in another channel, the request is refused with `OTHER_VOICE_CHANNEL`.

`radio` queues songs like the current one behind what is already queued and turns autoplay on. `seek` takes a point past the end as the end, and refuses live streams. With the `trackUri` of the track you mean, it answers `SEEK_TRACK_CHANGED` instead of moving another one.

`/guilds` includes each server's `iconUrl` and the `voiceChannelId` the bot is in, `/channels` lists the voice channels the bot can see with `listeners`, `full` and `joinable`, and tracks in `/player` and `/queue` have an `artworkUrl`. `iconUrl`, `voiceChannelId` and `artworkUrl` can be `null`.

`/live` lists one room per server with a current track, playing or paused: the track, its position, the voice channel and the `listeners` in it, each with `id`, `name`, `avatarUrl` and `deaf`. Bots are left out.

`/channels` lists every server with its member count (`members`), the channel the bot is in (`playerChannelId`, or `null`) and its voice channels, as in `/guilds/{id}/channels` plus the `people` in each.

`/stats` adds up the last 30 days of every server, and `/guilds/{id}/stats` of one: `plays`, `durationMs` (the length of the tracks, not the time somebody listened), the top 5 `tracks`, `artists`, `requesters` and `sources`, and the plays per hour in `hours`. Only the one for a server names who asked for the music. The bot keeps the last 5000 tracks of each server for this and deletes them when it leaves the server; `/history` shows the last 50.

Errors are `{"error": {"code": "...", "message": "..."}}`. The full schema is at `/api/v1/openapi.json`.

## Web control panel

With `API_TOKEN` set, the bot also serves a control panel at `http://API_HOST:API_PORT/` (default <http://127.0.0.1:38417/>). Open it and enter the token. It is laid out like a music app: your servers on the left, the chosen view in the middle, the queue on the right and the player along the bottom. On a phone the views are tabs. The address keeps the view and the server you are in.

- **Live:** a cover for each server with music, with the track, its progress and who is listening. It refreshes every second while the page is visible. Open one to control that server.
- **Server:** the current track, who asked for it and the people in the channel.
- **Search:** search or paste a link, to the end of the queue or to play next. If the bot is not in voice, choose the channel it joins; it never moves out of another one.
- **Player and queue:** previous, pause, skip, shuffle, loop, volume, autoplay and stop, which asks first. Drag or click the progress bar to move to an exact point of the song. Choose a track in the queue to jump to it, or clear the queue.
- **Listen here:** plays the same YouTube video in your browser, at the same point as the bot, and follows its track, pause and jumps. It can be a few seconds off. The YouTube player loads only when you press the button; from then on YouTube sees your visit and the address of the panel. Open the panel by a name (`localhost` or a domain): YouTube refuses many music videos on a page opened by an IP address.
- **History:** the songs played recently in the server.
- **Stats:** plays per day and per hour, and the top tracks, artists, people and sources of the last 30 days, for one server or all of them.
- **Settings:** language, theme, sign out, and the bot, Lavalink, plugin and poToken diagnostics of `/status`. The panel speaks English, Spanish, Turkish, Italian and Brazilian Portuguese, with a light, dark or system theme. If the bot stops answering, the panel keeps the last known state and reconnects by itself. Animations follow the reduced motion setting of your system.

The panel sends the token only in the `Authorization` header. The browser keeps it for the current tab, or until you sign out if you choose "Remember me on this device".

With Docker Compose, uncomment these lines of the `bot` service in `docker-compose.yml` and run `docker compose up -d`:

```yaml
    environment:
      - API_HOST=0.0.0.0
    ports:
      - "127.0.0.1:38417:38417"
```

Keep the `127.0.0.1` prefix, which makes the port reachable only from the host. To use the panel from elsewhere, put a reverse proxy with TLS in front of it. The page itself (`/`, `/panel.css` and its scripts, such as `/panel.js`) loads without the token and holds no data. Other paths outside `/api/v1` and `/mcp` answer 404 and do not count toward the lockout.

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
| Read | `list_guilds`, `get_status`, `get_live`, `list_servers_channels`, `get_stats`, `list_channels`, `get_player`, `get_queue`, `get_history` |
| Control | `play`, `pause`, `resume`, `skip`, `back`, `stop`, `shuffle`, `set_loop`, `set_volume`, `clear_queue`, `set_autoplay`, `jump_to`, `seek`, `start_radio` |

The transport is stateless Streamable HTTP: one JSON-RPC message per `POST`, no sessions, and `GET` or `DELETE` answer 405. Supported protocol versions are `2026-07-28`, which has no handshake, and `2025-11-25`, `2025-06-18`, `2025-03-26` and `2024-11-05`. Each tool says whether it only reads or can lose music, so a client can ask before it acts. A request with an `Origin` header from another site is refused with 403.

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

Before updating, get the new `docker-compose.yml` and `application.yml` too, as in [Quick Start](#quick-start).
`docker compose pull` only updates the images. Keep any changes you made to them.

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
SoundCloud in `.env` and recreate the bot container, because a restart does not read `.env` again:

```env
DEFAULT_SEARCH_PLATFORM=scsearch
```

```bash
docker compose up -d --force-recreate bot
```

Autoplay is YouTube-only and stays idle while SoundCloud is the default source.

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
bun run test           # tests, one worker per CPU core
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
