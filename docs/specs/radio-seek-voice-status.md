# 3.1.1: radio, seek, voice channel status, SponsorBlock

## Goal

Four small playback features, three of them taken from forks of BeatDock with credit to their authors, in Discord, the web API, the MCP server and the panel.

## Acceptance criteria

Radio (idea and command: FranciscoFonseca's fork)
1. `/radio [song]` queues the YouTube mix of one song after what is already queued, never replacing it. With `song`, that song is queued first and seeds the mix; without it, the current song does. With neither it answers that nothing is playing.
2. The mix leaves out what is queued, playing or was just played, as autoplay does, and its tracks are marked as autoplay ones. Autoplay goes on so the radio carries on, and loop goes off.
3. A song from another source (Spotify, SoundCloud) seeds the mix of its YouTube counterpart. With no mix the answer says so; the song itself still plays.
4. `/radio` has the checks of `/play`: voice channel, blocked addresses, Lavalink available.
5. `POST /guilds/{id}/radio` and the MCP tool `start_radio` do it from the current song.

Seek (dvir001's fork has ±10 s buttons; here it is an exact point)
6. The panel's progress bar can be dragged, clicked and moved with the keyboard; the song continues from that second when it is released. While it is dragged, polling does not move it. If the song changes meanwhile, nothing is sent.
7. `POST /guilds/{id}/seek` with `positionMs`, and the MCP tool `seek`. A point past the end counts as the end. With no track, and for live streams, it is refused with a message and the panel's bar is off.
8. A track held for a bot that is alone keeps being held and starts at the new point.

Voice channel status (antonynaumovic's fork)
9. With `VOICE_CHANNEL_STATUS=true` the voice channel's status shows `🎵 Title - Author` of the current track, cut at 500 characters. Off by default.
10. It is cleared when the queue ends and before the bot leaves, and follows the bot to another channel. Playback never waits for it or fails because of it; a missing permission is logged once per server. The invite link asks for that permission.

SponsorBlock (dvir001's fork)
11. With `SPONSORBLOCK_ENABLED=true` Lavalink skips the sponsor, self-promotion, interaction and non-music parts marked by the SponsorBlock community, from the first song on and also after a Lavalink restart. Off by default, and then nothing is asked of SponsorBlock.
12. The plugin is pinned and its version is part of the plugin check. A node without it logs a warning and plays normally.

Everything
13. Every new message exists in the five locales. README, `.env.example`, website, setup guide and agent skill describe the above.

## Out of scope

Autoplay that learns, `/seek` and ±10 s buttons in Discord, a radio button in the panel, choosing SponsorBlock categories.

## Files

`src/{config,index}.ts`, `src/player/{actions,autoplay,events,hold}.ts`, `src/commands/{play,radio}.ts`, `src/discord/{voiceStatus,invite}.ts`, `src/lavalink/{sponsorBlock,manager,recovery,pluginCheck}.ts`, `src/api/routes.ts`, `src/api/panel/`, `src/mcp/handler.ts`, their tests, `application.yml`, `locales/*.json`, docs.
