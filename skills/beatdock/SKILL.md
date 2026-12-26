---
name: beatdock
description: Controls a self-hosted BeatDock Discord music bot through its MCP server. Use it to discover guilds and voice channels, check what is playing, queue music and control playback (pause, resume, skip, back, stop, shuffle, loop, volume, autoplay, clear queue, jump to track, move to a point of the track, start a radio) and inspect bot status, queue, history, statistics and who is listening where.
---

# BeatDock

## What it does

BeatDock is a self-hosted Discord music bot. Its MCP server exposes the bot's web API as tools, so an MCP client can read the bot state and control playback in any Discord guild the bot has joined, using the same rules and validation as the web panel and slash commands.

The endpoint is stateless Streamable HTTP: send one JSON-RPC 2.0 message per `POST /mcp` request. The server does not open SSE streams and does not use `Mcp-Session-Id`. `GET /mcp` and `DELETE /mcp` return `405`.

## Connection

- Endpoint: `http://<bot-host>:<API_PORT>/mcp` (same host and port as the web API, default API port is the bot's `API_PORT`).
- Authentication: header `Authorization: Bearer <API_TOKEN>`, where `<API_TOKEN>` is the bot's `API_TOKEN` environment variable (at least 32 characters).
- Protocol versions: `2026-07-28` (no handshake: each request names its version in `_meta` and in the headers), and `2025-11-25`, `2025-06-18`, `2025-03-26`, `2024-11-05` (with `initialize`). MCP clients handle this themselves.
- Do not put the token in the URL, commit it, or print it in replies or logs.

Generic MCP client configuration (set `BEATDOCK_API_TOKEN` in your environment; never commit a real token):

```json
{
  "mcpServers": {
    "beatdock": {
      "type": "http",
      "url": "http://<bot-host>:<API_PORT>/mcp",
      "headers": {
        "Authorization": "Bearer ${BEATDOCK_API_TOKEN}"
      }
    }
  }
}
```

## First steps

1. Call `list_guilds` to get a `guild_id` (and see which guild is playing). Never guess or invent ids.
2. Call `get_player` for that `guild_id` to see what is playing and whether the bot is in voice.
3. If the bot is not in voice and the user wants music, call `list_channels` for the `guild_id`, pick a voice channel with `joinable: true`, and pass its `id` as `channel_id` to `play`.
4. Call `list_channels` only when you need a channel; call `get_queue` and `get_history` for the queue and recent tracks.
5. To look at every guild at once, call `get_live` (what plays) or `list_servers_channels` (who is in which voice channel) instead of one call per guild.

## Tools

| Tool | Arguments | Description |
| --- | --- | --- |
| `list_guilds` | none | Lists guilds the bot is in: `id`, `name`, `iconUrl`, `playing`, `voiceChannelId`. Start here for ids. |
| `get_status` | none | Bot and Lavalink diagnostics: uptime, ping, guild count, Lavalink connection, poToken and plugin status. |
| `get_live` | none | Every guild with a current track: player, voice channel and `listeners` (`name`, `deaf`). |
| `list_servers_channels` | none | Every guild with `members`, `playerChannelId` and its voice channels with the `people` in each. |
| `get_stats` | optional `guild_id` | The last 30 days: `plays`, `durationMs`, plays per hour, top 5 tracks, artists, requesters and sources. Without `guild_id`, every guild together and no requesters. |
| `list_channels` | `guild_id` | Lists voice channels the bot can see: `id`, `name`, `listeners`, `full`, `joinable`. |
| `get_player` | `guild_id` | Player state: current track, playing, paused, volume, loop, autoplay, position and queue length. |
| `get_queue` | `guild_id` | Queued tracks in play order (zero-based indices for `jump_to`). |
| `get_history` | `guild_id` | Recently played tracks, newest first. |
| `play` | `guild_id`, `query`, optional `channel_id`, optional `next` | Searches for `query` or URL and queues it. Use `channel_id` from `list_channels` when the bot is not in voice; it joins that channel. `next: true` puts it next in the queue. |
| `pause` | `guild_id` | Pauses the current track. |
| `resume` | `guild_id` | Resumes playback. |
| `skip` | `guild_id` | Skips the current track. |
| `back` | `guild_id` | Plays the previous track. |
| `stop` | `guild_id` | Stops playback, clears the queue and leaves voice (unless the guild is always-on). Destructive. |
| `shuffle` | `guild_id` | Shuffles the queue. |
| `set_loop` | `guild_id`, `mode` (`off`, `track`, `queue`) | Sets the loop mode. |
| `set_volume` | `guild_id`, `level` (integer 0..100) | Sets the player volume. |
| `clear_queue` | `guild_id` | Clears the queue without stopping the current track. |
| `set_autoplay` | `guild_id`, `enabled` (boolean) | Turns autoplay on or off. |
| `jump_to` | `guild_id`, `index` (integer >= 0) | Jumps to a queued track by its index from `get_queue` and plays it. |
| `seek` | `guild_id`, `position_ms` (integer >= 0), `track_uri` (optional) | Moves the current track to an exact position. A position past the end counts as the end. With `track_uri`, only if that is still the current track. |
| `start_radio` | `guild_id` | Queues songs like the current one behind what is already queued, and turns autoplay on. |

All tools return their JSON result as text and `structuredContent`. API errors come back as a tool result with `isError: true` and the text `<CODE>: <message>`; read that message and report it instead of retrying blindly. Wrong arguments come back the same way, as `INVALID_ARGUMENTS: <problem>`: correct them and call again.

Every tool has annotations: `readOnlyHint` on the reads, and `destructiveHint` on the ones that lose or reorder music.

## Recipes

### What's playing

1. `get_player` with `{"guild_id":"<guild_id>"}`.
2. If `player` is `null`, the bot is not playing in that guild. Otherwise report `track.title`, `track.author`, `playing`/`paused`, position, volume, loop, autoplay and `queueLength`.

### Play a song in a guild and channel

1. `list_guilds` to find the guild id.
2. `get_player` with that `guild_id`.
3. If the player exists, call `play` without `channel_id` (or with the player's `voiceChannelId`).
   If there is no player (or the bot is not in voice), call `list_channels` and choose a joinable channel, then pass its id as `channel_id`.

```json
{"guild_id":"<guild_id>","query":"artist - song","channel_id":"<channel_id>"}
```

Add `"next": true` to play it next instead of at the end. Report the returned `code`, `message` and `queued` count. If the bot is already in a different voice channel, `channel_id` is refused with `OTHER_VOICE_CHANNEL`; do not try to move the bot, ask the user instead.

### Queue, history and status

- Queue: `get_queue` with `{"guild_id":"<guild_id>"}`.
- History: `get_history` with `{"guild_id":"<guild_id>"}`.
- Status: `get_status` with `{}`.

### Statistics

1. `get_stats` with `{"guild_id":"<guild_id>"}`, or `{}` for every guild together.
2. `durationMs` is the length of the tracks played, not the time somebody listened. `hours[].start` is epoch milliseconds; convert it to the user's time zone. A requester with a `null` name is somebody Discord no longer finds in the guild.

### Who is listening

- `get_live` with `{}` for the guilds with music, or `list_servers_channels` with `{}` for every voice channel.

### Pause and resume

- Pause: `pause` with `{"guild_id":"<guild_id>"}`.
- Resume: `resume` with `{"guild_id":"<guild_id>"}`.

### Skip and back

- Skip: `skip` with `{"guild_id":"<guild_id>"}`.
- Back: `back` with `{"guild_id":"<guild_id>"}`.

### Stop

Only when the user asked to stop (it clears the queue and leaves voice):

```json
{"guild_id":"<guild_id>"}
```

Call `stop` with that argument and report what changed.

### Volume

```json
{"guild_id":"<guild_id>","level":50}
```

`level` must be an integer from 0 to 100.

### Loop

```json
{"guild_id":"<guild_id>","mode":"queue"}
```

`mode` is `off`, `track` or `queue`.

### Autoplay

```json
{"guild_id":"<guild_id>","enabled":true}
```

### Clear the queue

Call `clear_queue` with `{"guild_id":"<guild_id>"}`. The current track keeps playing. Confirm first if the user did not ask for it.

### Jump to a queued track

1. `get_queue` with `{"guild_id":"<guild_id>"}` to get the zero-based index.
2. `jump_to`:

```json
{"guild_id":"<guild_id>","index":2}
```

### Move to a point of the track

1. `get_player` gives the current `positionMs` and the track's `durationMs`. For "forward 30 seconds", add 30000 to the current position and send the track's `uri` as `track_uri`, so a song that has just changed is left alone.
2. `seek` with milliseconds from the start of the track. 1:30 is 90000:

```json
{"guild_id":"<guild_id>","position_ms":90000}
```

Live streams are refused with `SEEK_UNAVAILABLE`.

### Start a radio

`start_radio` with `{"guild_id":"<guild_id>"}` starts from the current track. To start from another song, `play` it first and call `start_radio` once `get_player` shows it as the current track. `RADIO_UNAVAILABLE` means YouTube has no mix for that song.

### Report what changed

After every action, report the result from the tool (`code`/`message` on success, or the `CODE: message` text on `isError: true`). Refresh with `get_player` or `get_queue` when the user wants the new state.

## Safety rules

- Confirm destructive actions (those with `destructiveHint`: `stop`, `clear_queue`, `shuffle`, `jump_to`, `skip` and `back`) when the user did not explicitly ask for them. Do not run them speculatively.
- Never invent guild, channel or track ids. Use ids returned by `list_guilds`, `list_channels` and `get_queue`.
- Never print, log or embed the bearer token in replies, URLs or tool arguments. The token belongs only in the `Authorization` header.
- Do not pass `channel_id` to move a player that is already in another voice channel; choose the existing channel or ask the user to stop first.
- Keep user-facing claims tied to the tool output; if a tool returns an error, report its code and message.

## Troubleshooting

- `401 UNAUTHORIZED`: missing or wrong `Authorization: Bearer <API_TOKEN>` header. Check the bot's `API_TOKEN` (at least 32 characters) and the client configuration. Never echo the token.
- `429 LOCKED_OUT`: too many failed auth attempts from this address; read the `Retry-After` header (seconds, typically 300) and wait before retrying.
- `403 FORBIDDEN_ORIGIN`: the request sent an `Origin` header that does not match the endpoint's scheme, host and port. CLI clients should omit `Origin`; browser clients must use the same origin.
- `400` with `-32022` Unsupported protocol version: use one of the versions in `data.supported`.
- `400` with `-32020` Header mismatch (version `2026-07-28`): `MCP-Protocol-Version`, `Mcp-Method` and, on `tools/call`, `Mcp-Name` must repeat what the body says.
- `405` on `GET /mcp` or `DELETE /mcp`: the endpoint is stateless; only `POST` JSON-RPC messages are accepted.
- `409 NO_PLAYER` / `409 OTHER_VOICE_CHANNEL` / `404 UNKNOWN_CHANNEL` / `409 CHANNEL_NOT_JOINABLE` on `play`: the bot is not in voice (or not in that channel). Call `get_player` and `list_channels`; pass a joinable `channel_id` only when the bot has no player, or stop/reconfigure when it is in another channel.
- `409 NOTHING_PLAYING` on playback controls: there is no active player in that guild; check `get_player`.
- `503 LAVALINK_UNAVAILABLE`, `502 LAVALINK_ERROR`, `503` on status/search: Lavalink is down or failed. Check `get_status` and report the problem; retry later instead of repeating a `play` immediately.
- `409 NO_RESULTS`: the search found nothing; ask for a different query or URL.
- `INVALID_ARGUMENTS`: check the argument names and types against the table above (snake_case arguments, `guild_id` a non-empty string).
- `-32601` Method not found or `-32602` Invalid params: check the method and the tool name. `-32700` Parse error means the request body was not valid JSON.
