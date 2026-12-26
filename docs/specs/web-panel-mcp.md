# BeatDock web control panel, MCP server and agent skill

Status: implemented in 3.x; feature contract.

## Goal

Make the bot controllable without opening Discord, and make the server-side behaviour behind that control safe enough to rely on:

1. Port the useful server-side changes from pull request #183: adding a track to a paused player must not restart the current track; the API must list voice channels and let `play` join one; fix the review findings in that work.
2. Serve a responsive, accessible, localised web control panel from the existing API server, better than the panel in #183.
3. Serve a Model Context Protocol (MCP) endpoint from the same process so agents can read and control the bot with the same bearer token.
4. Ship an agent skill describing how to connect and use the MCP tools.

No new runtime dependencies. Everything must compile into the single BeatDock binary, and no feature may expose a token, secret or private `.env` value.

## API additions

All routes live under `/api/v1`; body validation and the OpenAPI document come from `src/api/routes.ts`.

### Voice channels and guild details

- `GET /api/v1/guilds` adds `iconUrl` (`string | null`, Discord icon at 64 px) and `voiceChannelId` (`string | null`, the channel of the guild's player) to each guild. Existing fields stay.
- `GET /api/v1/guilds/{id}/channels` returns `{ channels: [{ id, name, listeners, full, joinable }] }`.
  - Only voice channels the bot can see (`ChannelType.GuildVoice` and viewable), sorted by category position then channel position as Discord does.
  - `listeners` counts non-bot members in the channel.
  - `joinable` is true when the bot may speak there and either already sits in that channel or the channel is joinable.
- Track views add `artworkUrl` (`string | null`).

### Play with a voice channel

`POST /api/v1/guilds/{id}/play` accepts an optional `channelId` (string, 1..32 chars) besides `query` and `next`.

- Existing player: if `channelId` is present and differs from the player's voice channel, answer `409 OTHER_VOICE_CHANNEL`; never move a player. If no `channelId` or it matches, queue there as before.
- No player: without `channelId` answer `409 NO_PLAYER`; with an unknown/unviewable channel `404 UNKNOWN_CHANNEL`; with a channel the bot cannot use `409 CHANNEL_NOT_JOINABLE`.
- New player: search first before connecting; if nothing is found or Lavalink/play fails, leave voice and answer the request's own error. `channelId` is used as both the player's voice channel and text channel, so the player message is posted in that channel's chat. Start the empty-channel destroy timer when nobody else is listening. If playback is stopped during the search, answer `409 PLAYER_GONE`.
- Existing player with no player message (for example an idle 24/7 player) gets one posted in its text channel when a play succeeds.
- Playback start failures must be surfaced (a non-404 error response from Lavalink is a failure, not a successful join) and leave the player retryable for the next play request. Adding tracks while paused keeps the paused track and position; an idle player paused while idle still starts unpaused.

### Additional queue/playback actions

- `POST /api/v1/guilds/{id}/clear` clears the queue through the shared player action (no body).
- `POST /api/v1/guilds/{id}/autoplay` body `{"enabled": boolean}` toggles autoplay through the shared player action.
- `POST /api/v1/guilds/{id}/jump` body `{"index": integer >= 0}` jumps to a queued track through the shared player action.

Responses keep the existing `{ ok, code, message }` shape and 409 error shape. Reuse existing locale keys; do not add new backend message keys.

## Web control panel

Served by the same Bun server as the web API:

- `GET /` serves `index.html`; `GET /panel.css`; `GET /panel.js`. These three are public (no bearer token) and hold no data or token. Other paths outside `/api/v1` answer 404 without the token and must not count toward the login lockout (browsers request `/favicon.ico` on their own). Any non-GET on those paths is 404/405 without counting failures.
- Every `/api/v1/*` request keeps the existing bearer check, lockout and JSON errors. The panel sends the token only in the `Authorization` header, never in a URL, and keeps it in `sessionStorage` by default or `localStorage` when "remember me" is chosen. Sign-out clears both; 401 clears it and stops polling; 429 shows the retry-after seconds and stops polling.
- Response headers for panel files: `Content-Type`, strict `Content-Security-Policy` (`default-src 'none'; script-src 'self'; style-src 'self'; img-src https:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`), `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Cache-Control: no-cache`.
- Browser code lives in `src/api/panel/panel.ts` (type-checked with its own DOM tsconfig), markup in `src/api/panel/index.html`, styles in `src/api/panel/panel.css`. The server embeds the transpiled script at build time so `bun build --compile` needs no runtime source files (macro or equivalent). Root tsconfig excludes `src/api/panel`; `bun run typecheck` checks both projects and CI/scripts use it.
- All panel strings live in every locale (`en`, `es`, `it`, `pt-BR`, `tr`) with `PANEL_*` keys. The page embeds all locale strings so the user can switch panel language without changing `DEFAULT_LANGUAGE`; bot messages remain in the bot's locale. Text from Discord/tracks is always inserted as text, never HTML.

### Better than the PR's panel (required)

- Polished, modern, responsive layout (visit at 360 px and 1280 px): header with bot status/uptime/ping/stats, sign-in card, play card, active player cards, guild list, history and diagnostics. Light/dark theme toggle that follows the system by default and is remembered. Language selector for all five locales.
- Play form chooses guild and voice channel (loaded when the guild changes, showing listeners and disabled reasons for full/no-permission/bot-elsewhere), query and play-next. It joins voice when the bot is not there, with clear status/error messages.
- Player controls: previous, pause/resume, skip, shuffle, loop cycle, volume (debounced, keyboard-accessible), autoplay toggle, clear queue, stop with confirmation, and "add song" focusing the play form for that guild. Every successful action refreshes immediately.
- Full queue list (scrollable, not only the next five), with index, author, duration and a jump-to button per track. Artwork where available (https only), live-stream badge, and a progress bar interpolated locally every second between polls.
- History list for the selected/live guild and a diagnostics area showing bot and Lavalink state, uptime, ping, poToken/error summary and plugin status from `/status` without rendering secrets.
- Polls every 3 s while visible; refresh immediately when the tab becomes visible and after every action. Stale responses from an older refresh are ignored; a load in flight when sign-out occurs cannot send later requests. If the bot stops answering, show an offline banner and keep the last state; recover automatically when it answers again. Do not rebuild cards on every position tick or while a volume slider/control is focused; preserve keyboard focus across legitimate rebuilds and do not steal focus from a control the user moved to while an action was pending.
- Accessibility: labelled controls, visible focus, semantic headings/lists, aria-live for status, reduced-motion support, tap targets usable on a phone, no horizontal overflow at 360 px.
- Tests: panel rendering/escaping/strings across locales, file map and headers, public vs protected routes, lockout not triggered by unknown public paths, MCP/panel coexistence.

## MCP server

The bot exposes a stateless Streamable HTTP MCP endpoint at `/mcp` on the same host/port and behind the same bearer authentication as the API.

- `POST /mcp` accepts one JSON-RPC 2.0 message:
  - Request -> JSON response (`application/json`) with `jsonrpc: "2.0"`, same `id`.
  - Notification (no `id`, e.g. `notifications/initialized`) -> HTTP 202 with empty body.
  - Invalid JSON/JSON-RPC -> HTTP 400 with JSON-RPC error.
- `GET /mcp` and `DELETE /mcp` return HTTP 405 (no server-initiated SSE stream / stateless). The endpoint does not require or issue `Mcp-Session-Id`.
- Authenticate with the existing bearer token before parsing; missing/wrong token returns the existing 401/429 JSON error. Validate the `Origin` header: absent is allowed (CLI clients); present must match the request's scheme/host (same origin), otherwise 403 before acting. If `MCP-Protocol-Version` is present and unsupported, return 400.
- Lifecycle: `initialize` negotiates protocolVersion (support `2025-06-18`, `2025-03-26`, `2024-11-05`; echo a supported requested version, else reply with latest supported), reports capabilities `tools`, `serverInfo` `{name:"beatdock", version}` and short instructions. `ping` returns `{}`.
- `tools/list` returns tool definitions with JSON Schema `inputSchema` and `description`.
- `tools/call` calls the shared API route behind the same validation/rules; success result has `content: [{type:"text", text:"..."}]`, `structuredContent` with the JSON body, `isError: false`; API/route errors return `isError: true` with the code/message text, not a protocol crash. Unknown tool or malformed arguments are JSON-RPC `-32602`/tool error per MCP rules consistently.
- Tools (names stable for the skill):
  - reads: `list_guilds`, `get_status`, `list_channels` (`guild_id`), `get_player` (`guild_id`), `get_queue` (`guild_id`), `get_history` (`guild_id`)
  - actions: `play` (`guild_id`, `query`, optional `channel_id`, `next`), `pause`, `resume`, `skip`, `back`, `stop`, `shuffle` (`guild_id`), `set_loop` (`guild_id`, `mode`: off|track|queue), `set_volume` (`guild_id`, `level` 0..100), `clear_queue` (`guild_id`), `set_autoplay` (`guild_id`, `enabled` boolean), `jump_to` (`guild_id`, `index` integer >= 0)
- Tool descriptions explain when to use `channel_id` (bot not in voice), that `stop` leaves voice/clears queue, and identifiers come from `list_guilds`/`list_channels`.
- Tests: auth, origin validation, protocol headers, initialize, initialized notification 202, ping, tools/list, every tool's route mapping and success/error result, invalid JSON/method, MCP route not public.

## Agent skill

`skills/beatdock/SKILL.md` is a standard agent skill:

- Frontmatter `name: beatdock` and a description explaining it controls a self-hosted BeatDock Discord music bot through its MCP server.
- How to connect: MCP Streamable HTTP endpoint `http://<bot-host>:<API_PORT>/mcp`, header `Authorization: Bearer <API_TOKEN>`, env/agent config example, no token committed.
- Workflow: discover guild/channel ids, check player/queue, join/play with optional `channel_id`, control playback, report what changed. Safety: confirm destructive actions (stop, clear_queue, shuffle, jump) when the user did not ask for them; never invent ids; do not print the token.
- Exact recipes: what's playing, play a song in a guild/channel, pause/resume/skip/back/stop/volume/loop/autoplay/clear/jump, list queue/history/status.
- Works against the real bot through the MCP endpoint described above.

## Files and constraints

- Keep `src/player/actions.ts` as the single home of playback rules; API/MCP/panel must not copy them.
- No inline lint suppressions, no raised limits; respect `complexity <= 10`, `cognitive <= 15`, `max-depth 3`, `max-nested-callbacks 3`, `max-params 4`, `max-lines-per-function 60`.
- No new dependencies. No changes to `Dockerfile` needed if assets/scripts are embedded.
- Update README/API docs for panel, MCP, skill and new routes/body fields. OpenAPI stays generated from routes.
- Tests sit next to code as `*.test.ts`; test behaviour first, do not weaken existing tests. Run `bun lint --type-aware`, `bun check`, `bun check -p src/api/panel`, `bun test`.
