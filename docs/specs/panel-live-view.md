# Panel: live view and motion

## Goal

Keep the current panel style (colours, cards, top bar) and make it feel alive, with a view that shows what every server is listening to right now.

The browser never receives the bot's own audio: Lavalink has no stream for it. "Listen here" plays the same YouTube video at the same point.

## Acceptance criteria

API
1. `GET /api/v1/live` (bearer token, in the OpenAPI document) returns `{ rooms: [{ guildId, guildName, channelId, channelName, player, listeners: [{ id, name, avatarUrl, deaf }] }] }`: one room per server whose player has a current track, playing or paused. `player` is the existing player view. `name` is the server display name, `avatarUrl` an https URL at 64 px, `deaf` true when the member is deafened by themselves or by the server. Bots are never listed.
2. A room whose channel is unknown to the bot still appears, with `channelName: null` and no listeners.

Layout (music app; replaces the stacked cards of the first build)
3. Desktop, from 1000 px: a sidebar (brand, Live with the total of people listening, History, one row per server with cover, name and current track, then connection state and Settings), a main area with the search box on top, the queue on the right, and a transport bar across the bottom. The page itself does not scroll; the sidebar list, the queue and the main area scroll on their own.
4. Live is the default view: a wall with one cover tile per room, the first one larger, each with server and channel, title, author, progress, up to four avatars and the number of people listening. Deafened people do not count. Live streams show the live chip instead of time; paused rooms are marked and their motion stops. With no rooms, an empty state says so. A tile opens its server.
5. Server view: cover with a turning record, large title, author, requester, avatars and names of the people listening with deafened ones marked. A server with nothing playing shows an empty state and the voice channel choice for the first song. The requester's name shows while they are in the channel.
6. The view and server are kept in the URL hash, so reload and Back work. It works with the keyboard and marks the current item for screen readers.
7. The transport bar acts on the chosen server: shuffle, previous, pause, skip, loop, autoplay, volume and stop as icons with an accessible name and a tooltip, position and length, and "Listen here". Stop still asks for confirmation.
8. Below 1000 px: one column and a bottom tab bar (Live, Room, Queue, History), a server picker in the header, a mini player above the tabs outside Room, and touch targets of at least 44 px.
9. Changes in Discord show within 2 seconds while the tab is visible; position moves every second between requests. Hidden tabs do not poll `/live`.
10. Everything the panel does today still works: sign-in, sign-out, language, theme, every control, queue jump and clear, history, diagnostics, offline banner, focus and scroll kept while polling.

18. While the bot is alone in its channel, Lavalink holds the track. The API returns `waiting: true` and the held position; Live and Room say that the bot waits for someone to join and nothing moves; "Listen here" plays on its own, says so, and joins the server's position once someone is in. The stall watchdog leaves such a player alone. Lavalink drops a track that sends no audio for a minute: the bot keeps it, with its position and the queue, and gives it back when someone joins or the track is skipped or stopped.

Listen here
11. For a YouTube track, "Listen here" opens an embedded player (`https://www.youtube-nocookie.com/embed/<id>`) at the server's current position. The player is not loaded before the click (cover pictures may already come from YouTube). For other sources the button is disabled and says why.
12. While it is open it follows the server: new track, pause, resume, and a jump of more than 3 seconds. It closes with its own button, on sign-out, when the server changes and when nothing plays. A video that cannot be embedded shows a message with a link to YouTube.
13. The player is at least 200x200, always visible and never covered. The video id is taken from `uri` and must match `[A-Za-z0-9_-]{11}`; only messages from that iframe and that origin are read. The page loads no external script.

Motion
14. The current cover, blurred, behind the page, light that follows the pointer and tilt on live tiles, counting numbers, title reveal only when the track changes, equaliser bars, sliding mark on the current item, sparks on primary actions. Polling never restarts an animation.
15. With `prefers-reduced-motion` nothing moves by itself. Animations stop when the tab is hidden.
16. Works at 390 px and 1440 px with no horizontal scroll, in light and dark, with text contrast of at least 4.5:1.
17. Own code, no new dependencies. The Content-Security-Policy gains only `frame-src https://www.youtube-nocookie.com` and, for the logo, `img-src 'self'`. Text from Discord or tracks only reaches the page as text. All new strings exist in the five locales.

## Out of scope

Browser audio for sources other than YouTube, seek, statistics, WebSocket or SSE, new MCP tools.

## Files

`src/api/{context,routes}.ts` and their tests, `src/api/panel/`, `locales/*.json`, `src/api/webPanel.test.ts`, `README.md`, `CHANGELOG.md`.
