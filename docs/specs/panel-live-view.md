# Panel: live view and motion

## Goal

Keep the current panel style (colours, cards, top bar) and make it feel alive, with a view that shows what every server is listening to right now.

"Live" is visual: track, position and people. The browser does not play the audio.

## Acceptance criteria

API
1. `GET /api/v1/live` (bearer token, in the OpenAPI document) returns `{ rooms: [{ guildId, guildName, channelId, channelName, player, listeners: [{ id, name, avatarUrl, deaf }] }] }`: one room per server whose player has a current track, playing or paused. `player` is the existing player view. `name` is the server display name, `avatarUrl` an https URL at 64 px, `deaf` true when the member is deafened by themselves or by the server. Bots are never listed.
2. A room whose channel is unknown to the bot still appears, with `channelName: null` and no listeners.

Views
3. The top bar has a two-option switch, Live and Panel. Live is the default; the choice is kept in the URL hash, so reload and Back work. It works with the keyboard and marks the current view for screen readers.
4. Live shows one card per room: cover with a turning record, server and channel, title, author, progress and time, up to four avatars and the number of people listening. Deafened people do not count as listening. Live streams show the live chip instead of time; paused rooms are marked and their motion stops.
5. Changes in Discord (track, pause, someone joining or leaving) show within 2 seconds while Live is open and the tab is visible. Position moves every second between requests. Hidden tabs do not poll `/live`.
6. Activating a card opens Panel on that server. Panel shows the names of the people listening, with deafened ones marked.
7. Servers with nothing playing are listed under the cards with a button that opens Panel with that server chosen in the play form. With no rooms at all, an empty state says so.
8. Everything the panel does today still works: sign-in, language, theme, every control, stop confirmation, queue jump and clear, history, diagnostics, offline banner, focus and scroll kept while polling.

Motion
9. Aurora behind the top of the page, light that follows the pointer on cards, tilt on live cards, counting numbers, title reveal only when the track changes, equaliser bars, sliding view switch, sparks on primary actions. Polling never restarts an animation.
10. With `prefers-reduced-motion` nothing moves by itself. The aurora stops drawing when the tab is hidden, and the page works without WebGL.
11. Works at 390 px and 1440 px with no horizontal scroll, in light and dark, with text contrast of at least 4.5:1.
12. Own code, no new dependencies, and the Content-Security-Policy is unchanged. Text from Discord or tracks only reaches the page as text. All new strings exist in the five locales.

## Out of scope

Audio in the browser, seek, statistics, WebSocket or SSE, new MCP tools.

## Files

`src/api/{context,routes}.ts` and their tests, `src/api/panel/`, `locales/*.json`, `src/api/webPanel.test.ts`, `README.md`, `CHANGELOG.md`.
