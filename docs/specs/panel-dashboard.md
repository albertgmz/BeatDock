# Panel dashboard, 3D mascot, statistics, MCP completion and site

## Goal

Make the panel easier to find your way in and richer in information, bring the mascot to life in the panel and on the site, and finish the MCP server.

Extends `panel-live-view.md` and `web-panel-mcp.md`; what they require still holds unless this file changes it.

## A. API and MCP

1. History keeps the last 5000 tracks per server instead of 50. `/history`, the panel list and `GET /guilds/{id}/history` still show the last 50. No schema change. Leaving a server still deletes its rows.
2. `GET /api/v1/stats` (all servers) and `GET /api/v1/guilds/{id}/stats` cover the last 30 days and return:
   `{ since, plays, durationMs, tracks: [{ title, author, uri, plays }], artists: [{ author, plays }], requesters: [{ id, name, avatarUrl, plays }], sources: [{ source, plays }], hours: [{ start, plays }] }`.
   `since` and `start` are epoch ms; `durationMs` adds the length of the tracks, not the time heard; the lists hold at most 5 entries, most played first; `hours` has one entry per hour with plays, so the browser groups them in its own time zone. `name` and `avatarUrl` are null when Discord does not know the person. Autoplay picks count as plays but have no requester. The global one leaves `requesters` empty.
3. `GET /api/v1/channels` returns `{ servers: [{ guildId, guildName, iconUrl, members, playerChannelId, channels: [{ id, name, listeners, full, joinable, people: [{ id, name, avatarUrl, deaf }] }] }] }`: every server of the bot with the voice channels it can see, in Discord's order. Bots are not in `people`.
4. The three routes need the token and are in the OpenAPI document.
5. MCP: tools for everything the API offers, adding `get_live`, `get_stats` (optional `guild_id`) and `list_servers_channels`; tool annotations (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`) and titles; the current protocol revision supported next to the older ones. An official MCP client connects, lists the tools and calls a read tool against a running server.
6. `skills/beatdock/SKILL.md`, README and CHANGELOG say so.

## B. Panel

7. Views: Home, Player, Queue (phone only; a column on desktop), Stats, History. Home replaces Live and is the default; the old `#live` and `#room/<id>` links still work.
8. Home: the mascot with a short line about what is happening (playing, waiting, nothing playing), the wall of rooms, key numbers (plays today, last 30 days, hours of music, people listening, servers), top tracks and the latest history. With nothing playing it leads to the search box.
9. Touching the server name at the top opens a panel with every server and its voice channels: who is in each, where the bot is, what it plays, which are full or closed to it. Choosing a channel selects the server and that channel for the next song. The bot is never moved while it has a player elsewhere; the panel says so. A sheet from the bottom on the phone, a popover on desktop; Escape, a touch outside and Back close it, and focus returns to the button. On desktop the same button sits at the top of the main area.
10. Player shows more: source, length, requester, position in the queue, time left in the queue, link to the original, volume, loop and autoplay state in words.
11. Stats: for the chosen server or all of them: key numbers, plays per day (30 days), plays by hour of the day, top tracks, artists, people and sources. Charts are own SVG or CSS with text alternatives. An empty state when there is no history.
12. The 3D mascot is on the sign-in page and on Home: it looks at the pointer or the last touch, blinks, floats, moves to the beat while music plays, sleeps with closed eyes when nothing plays, and smiles when touched, and moves its mouth as if talking when its line on Home changes. Without WebGL it is the static logo. It does not draw when hidden, off screen or the tab is hidden, and stands still under reduced motion.
13. No duplicated controls or labels; every section has a heading; all strings in the five locales.

## C. Site (`docs/`)

14. The mascot in the hero is the 3D one, with the same behaviour and fallback (`assets/mascot/hero.webp`).
15. A section shows the control panel (real screenshots, no invented data) and one shows the MCP server with a copyable client configuration. The menu links to them. Both are marked as coming with the next release until it ships.
17. The first thing after the headline is "Paste this into your AI": one small copy button with the Claude, ChatGPT and Gemini logos; the prompt itself is not shown. It makes any AI assistant guide a beginner through setting up BeatDock, step by step. It points to `docs/setup.md`, a guide written for agents with the exact steps, checks and common failures, taken from the README. The person types secrets into `.env` themselves, never into the chat. The manual Docker steps stay available below as the second way.
18. All copy is plain and short: simple words, one idea per sentence, at most two short sentences per block. No clever slogans, jargon or explanations of how it works inside. What does not help someone decide or install is removed.
16. Everything else keeps its style. No new external request. 390 px and 1440 px without horizontal scroll, contrast of at least 4.5:1, keyboard and reduced motion work.

## Out of scope

Time actually heard, seek, WebSocket, a body for the 3D mascot, new dependencies, releasing or publishing.
