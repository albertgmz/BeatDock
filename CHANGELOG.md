# Changelog

All notable changes to BeatDock are documented in this file.

Format based on [Keep a Changelog](https://keepachangelog.com/). This project uses [Semantic Versioning](https://semver.org/).

## [3.2.1] - 2027-01-01

### Added
- When playback fails (the last song, or three in a row) and the deployed `application.yml` is from another version, the bot says so in the channel. An old `application.yml` is a common reason for no sound after an update

### Fixed
- With `VOTE_SKIP=true`, a stop pressed together with the last vote to skip no longer stops the music without its own votes

## [3.2.0] - 2027-01-01

### Added
- `HIDE_PROJECT_LINKS=true` removes the GitHub buttons from `/about` and the welcome message
- `/remove`, `/move`, `/seek` and `/help` commands
- `/play` suggests songs while you type, from your server's history and from a search
- A song name with no results is also looked for on YouTube Music and SoundCloud
- Buttons have their own icons. The bot uploads them to its Discord application on its first start
- `VOTE_SKIP=true` asks for the votes of half the listeners to skip or stop when 3 or more are listening

All of these come from ideas in [ar2hh](https://github.com/ar2hh)'s fork.

### Security
- A link behind a search prefix, such as `ytsearch:http://10.0.0.1`, no longer skips the address checks.
  Found and fixed by [ar2hh](https://github.com/ar2hh)

### Fixed
- A song asked for while the bot is being stopped is no longer lost, and two requests at the same time both
  reach the queue. Found by [ar2hh](https://github.com/ar2hh)
- The voice channel status left behind by a crash is cleared at the next start. Found by
  [ar2hh](https://github.com/ar2hh)
- Song titles with `$&` or similar signs show as they are

### Changed
- Messages, the control panel, the web API and the MCP server show your bot's own name instead of
  BeatDock. Suggested by [ar2hh](https://github.com/ar2hh) (#191)

## [3.1.2] - 2026-12-26

### Fixed
- Songs no longer fail one after another for up to 10 minutes when YouTube rejects the visitor id
  Lavalink is using: the track is retried with a new one (#187). Diagnosed and patched by
  [ElKiro1311](https://github.com/ElKiro1311)

### Changed
- Lavalink `youtube-plugin` comes from a [fork](https://github.com/AlbertGMZ/youtube-source/tree/visitor-id-retry)
  with that patch until [youtube-source](https://github.com/lavalink-devs/youtube-source/issues/261) has a
  fix. Update `application.yml` together with the image and recreate the Lavalink container

## [3.1.1] - 2026-12-25

Update `application.yml` together with the image: it brings the SponsorBlock plugin. Then run
`docker compose pull && docker compose up -d --force-recreate`.

### Added
- `/radio [song]` queues songs like the current one, or like the one you name, behind what is already
  queued, and keeps going with autoplay
- Move to an exact point of the current song: drag, click or use the keyboard on the progress bar of the
  control panel, `POST /guilds/{id}/seek` in the web API or the MCP tool `seek`
- `VOICE_CHANNEL_STATUS=true` shows the current song as the status of the voice channel. It needs the
  "Set Voice Channel Status" permission, which the invite link now asks for; in servers where the bot
  already was, give it to the bot's role
- `SPONSORBLOCK_ENABLED=true` skips the sponsor, self-promotion, interaction and non-music parts of
  YouTube videos with [SponsorBlock](https://sponsor.ajay.app)
- Web API: `POST /guilds/{id}/radio`
- MCP: the tools `seek` and `start_radio`, also in the agent skill

`/radio` builds on work by [FranciscoFonseca](https://github.com/FranciscoFonseca), the voice channel
status on work by [antonynaumovic](https://github.com/antonynaumovic), and moving inside a song and
SponsorBlock on work by [dvir001](https://github.com/dvir001), each in their own fork of BeatDock.

### Changed
- The website and the setup guide cover the control panel, the statistics and the MCP server, and the
  pictures of the panel show real songs

## [3.1.0] - 2026-12-25

### Added
- Web control panel, served by the bot at `/` on the web API port when `API_TOKEN` is set
- Control panel laid out like a music app, on desktop and phones: a Home with a
  3D mascot, what plays in every server and the key numbers, a player with the facts of the track,
  the queue, the history and a player bar, with motion that respects the reduced motion setting
- Control panel: statistics of the last 30 days, for one server or all of them
- Control panel: the server name opens every server with its voice channels, to see who is where and
  choose where the next song plays
- Control panel: "Listen here" plays the current YouTube video in your browser, in step with the bot.
  The YouTube player loads only when the button is pressed
- Control panel: a message when the bot is alone in its channel, where Lavalink holds the track until
  someone joins. The API says so with `waiting` in the player
- Web API: `GET /live` lists the servers with a current track, its position and the people listening
- MCP server at `/mcp` on the same port and with the same token, and an agent skill for it in
  `skills/beatdock`
- Web API: `GET /guilds/{id}/channels` lists voice channels, and `play` takes a `channelId` to join
  one when the bot is not in voice
- Web API: `GET /stats` and `GET /guilds/{id}/stats` add up the last 30 days: plays, plays per hour, and
  the top tracks, artists, people and sources
- Web API: `GET /channels` lists every server with its voice channels and the people in them
- MCP: protocol revisions `2026-07-28` and `2025-11-25`, the tools `get_live`, `get_stats` and
  `list_servers_channels`, and a title and annotations for every tool
- Web API: `clear`, `autoplay` and `jump` actions
- Web API: `iconUrl` and `voiceChannelId` for each guild, `artworkUrl` for each track in the player
  and the queue

The control panel, joining a voice channel from the web API and the fix for adding tracks while paused
build on work by [ElKiro1311](https://github.com/ElKiro1311)
([#183](https://github.com/albertgmz/BeatDock/pull/183)).

### Changed
- The bot keeps the last 5000 tracks of each server instead of 50, for the statistics. `/history` still
  shows the last 50
- Lavalink `youtube-plugin` pinned to upstream snapshot `da1f4715`. Update `application.yml` together
  with the image. If you added an `oauth` block for the plugin, its format changed: see the
  [youtube-source README](https://github.com/lavalink-devs/youtube-source#lavalink)

### Fixed
- A bot alone in its voice channel no longer runs through its queue unheard, nor restarts the track and
  reports it as stuck: it keeps the track and its position until someone joins
- Videos with auto-dubbed audio play their original audio instead of the dub (#160). If you installed
  the patched plugin by hand, undo it: restore the `lavalink.plugins` block and remove the
  `lavalink-plugins` mount
- Adding tracks while paused no longer restarts the current track
- A track that Lavalink fails to start is reported as an error, and playing again retries it instead
  of queueing it twice

## [3.0.1] - 2026-12-19

### Changed
- Bun `1.5.0`; running from source now needs Bun 1.5.0+
- `bun check` and `bun lint` replace `tsc` and ESLint, with the lint rules in `bunfig.toml`
- Removed development packages: `eslint`, `@eslint/js`, `typescript-eslint`, `typescript`,
  `eslint-plugin-sonarjs`

### Fixed
- The web API's OpenAPI document reports the BeatDock version instead of `1`
- Project documentation, issue templates and the website match 3.0

## [3.0.0] - 2026-12-19

Rewritten in TypeScript on Bun. The image holds one compiled binary; Node.js is gone.

### Breaking
- Update `docker-compose.yml` and `application.yml` together with the image. The `pot-refresher`
  service and `scripts/pot-refresher.sh` are removed (the bot refreshes the poToken itself), the
  bot needs the `beatdock-data` volume, and the old `node` healthcheck in a compose file must go
  (the image has its own). Then run `docker compose pull && docker compose up -d --force-recreate
  --remove-orphans`, which also removes the old `pot-refresher` container
- Removed `LAVALINK_MAX_RECONNECT_ATTEMPTS`, `LAVALINK_BASE_DELAY_MS`, `LAVALINK_MAX_DELAY_MS`,
  `LAVALINK_HEALTH_CHECK_INTERVAL_MS` and `LAVALINK_RESET_ATTEMPTS_AFTER_MINUTES`; the bot now
  retries its own Lavalink for as long as it takes
- Invalid configuration values stop the bot at startup instead of being replaced by defaults
- Running from source needs Bun 1.4.4+ (`bun start`) instead of Node.js

### Added
- Web API with an OpenAPI document, off unless `API_TOKEN` is set (`API_HOST`, `API_PORT`)
- `/history` (`DATABASE_PATH`), `/status` diagnostics, and `/247` to keep the bot in voice
  ([#158](https://github.com/albertgmz/BeatDock/issues/158))
- Stuck-playback watchdog
- Links pasted without `https://` are accepted
- `BGUTIL_URL`, and `DEV_GUILD_ID` to register commands to one server while developing

History, `/status`, the watchdog and pasted links build on work by Francisco Fonseca
([#171](https://github.com/albertgmz/BeatDock/pull/171),
[#172](https://github.com/albertgmz/BeatDock/pull/172),
[#173](https://github.com/albertgmz/BeatDock/pull/173),
[#174](https://github.com/albertgmz/BeatDock/pull/174)).

### Changed
- Lavalink `4.3.0` (Alpine), `bgutil-ytdlp-pot-provider` `2.0.2`, `youtube-plugin` `7e11ffa`,
  LavaSrc `4.8.3`, `discord.js` `14.28.1`, `lavalink-client` `2.11.2`
- SoundCloud is served by the third-party Soundy plugin, pinned by commit

### Fixed
- The bot reconnects after Lavalink restarts or freezes, and playback resumes
  ([#176](https://github.com/albertgmz/BeatDock/issues/176))
- SoundCloud tracks that failed with "Did not detect any supported formats"
- `/filter` reset now also clears the EQ preset
- Autoplay seeds from the most recent tracks instead of the oldest
- More IPv6 forms of private addresses are refused by the link guard

### Security
- `bgutil-ytdlp-pot-provider` `2.0.2` fixes a remote code execution vulnerability
  (GHSA-qpv9-8xfj-xx9m)
- Lavalink no longer logs request payloads, which included the poToken

## [2.11.1] - 2026-09-26

### Changed
- `lavalink-client` bumped to `2.11.0` and `discord.js` to `14.27.0`, which also brings `ws` to
  `8.21.3` (fixes a remote memory-exhaustion DoS and an uninitialized-memory disclosure)
- CI: `actions/checkout` `6.0.3`, `docker/metadata-action` `6.1.0`

### Added
- Troubleshooting entry for videos that play an English AI dub instead of their original audio,
  with a workaround until `youtube-plugin` fixes it upstream
  ([#160](https://github.com/albertgmz/BeatDock/issues/160))

## [2.11.0] - 2026-08-21

### Fixed
- YouTube playback failing with "All clients failed to load the item" (`This video requires
  login` / `Sign in to confirm you're not a bot`). Two causes: YouTube has blocked every client
  the plugin could still reach anonymously, and stacks updated in place were never picking up
  the 2.10.0 config at all - `application.yml` is bind-mounted as a single file, and Docker
  binds single files by inode, so `docker compose restart` and a plain `docker compose up -d`
  both keep serving the pre-update file indefinitely
- Documented update command now uses `--force-recreate`, and the Portainer equivalent
  ("Pull and redeploy" with "Re-pull image and redeploy") is spelled out. A `docker:update`
  npm script wraps the correct invocation
- A queue that ends on a track that could not be played no longer reports that it "finished"
- README's example `docker-compose.yml` no longer publishes Lavalink's port `2333` to the host,
  matching the real compose file. The example previously exposed the control API - including the
  poToken hot-swap route - with a default password

### Changed
- Lavalink `youtube-plugin` pinned to upstream snapshot `f45bbb7a`, which carries the `IOS`
  client fixes absent from release 1.18.2. `IOS` is now the primary stream provider and needs no
  poToken; `WEB`/`WEBEMBEDDED`/`ANDROID_VR` stay in the list so playback self-heals when they are
  unblocked. Revert to a release pin once one ships these fixes. Note that `IOS` serves no Opus
  formats, so Lavalink now transcodes AAC to Opus for tracks it handles - a small but real CPU
  cost on constrained hosts such as a Raspberry Pi
- `bgutil-ytdlp-pot-provider` bumped to `1.3.2`, which mints WebPO tokens from the homepage
  challenge to work around the 403s in the same YouTube change
- `trackStuck` now feeds the same failure handling as `trackError` instead of only logging

### Added
- Playback failure breaker: after 3 consecutive failures in a guild the bot says so once in the
  channel, stops the queue and turns off autoplay, instead of silently skipping every track and
  letting autoplay refill the queue from the same dead source
- Startup warning when the Lavalink node's loaded plugin versions do not match the ones this
  release pins, with the command to recreate the container
- `scripts/test-resilience.js`, and CI now runs `npm test`

## [2.10.0] - 2026-07-06

### Added
- Automated, credential-free YouTube **poToken** refresh for the self-hosted Docker stack.
  Two new services — `bgutil-provider` (mints the token on the host's own IP) and
  `pot-refresher` (pushes it to Lavalink's `POST /youtube` hot-swap route every
  `POT_REFRESH_INTERVAL` seconds) — restore playback of non-music videos and autoplay/RD-mix
  recommendations without any Google account, API key, or manual token pasting
- `POT_REFRESH_INTERVAL` environment variable to tune the refresh cadence (default: 1800s)

### Changed
- Lavalink `youtube` clients are now `MUSIC, WEB, WEBEMBEDDED, ANDROID_VR`. The `WEB` client
  (backed by the auto-refreshed poToken) handles arbitrary videos and RD mixes; dropped
  `TVHTML5_SIMPLY`, which triggered YouTube's "Sign in to confirm you're not a bot" detection

### Fixed
- Non-music videos (film/movie clips) that failed with "This video is not available" now play
- Autoplay no longer silently stops on tracks whose RD mix only `ANDROID_VR` could not resolve
  ("Could not find tracks from mix")

## [2.9.0] - 2026-06-07

### Changed
- Autoplay recommendations now rely solely on YouTube's native radio (RD mix), seeded from
  recent tracks, replacing the previous custom `ytmsearch:` text-search heuristic
- Autoplay now queues up to 25 related tracks per refill (configurable via `AUTOPLAY_TARGET_COUNT`)

### Fixed
- Autoplay no longer repeats the same song: hardened deduplication (within-batch checking,
  wider history window, and version-variant title matching such as `(Live)` vs `(Official Video)`)
- Removed the random no-dedup fallback that could re-add recently played tracks

### Added
- `AUTOPLAY_TARGET_COUNT` environment variable to control how many tracks autoplay queues
- Light non-music filter to skip reactions, trailers, interviews and live streams in autoplay

## [2.7.4] - 2026-03-22

### Added
- Default search platform configuration via `DEFAULT_SEARCH_PLATFORM` environment variable
- Search platform documentation added to website

### Changed
- Default search platform changed from `ytsearch` (YouTube) to `ytmsearch` (YouTube Music)

## [2.7.3] - 2026-03-16

### Changed
- Slash commands are now auto-deployed on startup, no more manual `npm run deploy` step
- Removed `CLIENT_ID` environment variable requirement, only `TOKEN` is needed now
- Removed `deploy-commands.js` script and related documentation

## [2.7.1] - 2025-06-15

### Fixed
- Code review improvements and security hardening
- Player display now updates correctly after volume and shuffle commands

## [2.7.0] - 2025-06-08

### Added
- `/invite` command to generate a bot invite link with only the required permissions
- Startup invite URL logged to container output on every boot
- Welcome embed sent when the bot joins a new server
- Autoplay mode that plays related tracks when the queue empties (`/autoplay`)
- `AUTOPLAY_DEFAULT` environment variable to enable autoplay by default
- Public Lavalink server fallback, no self-hosted server needed
- Automatic node rotation when a public server goes down

## [2.6.0] - 2025-05-20

### Added
- Italian translation (`it`)
- `next` option on `/play` to add tracks to the front of the queue
- Unified search/queue UI with dropdown track selection menu

## [2.4.2] - 2025-04-28

### Fixed
- Duplicate command names detected and skipped during deploy
- Switched to non-Alpine Lavalink image for DAVE and ARM64 support
- Expired Discord interaction handling

### Changed
- Bumped lavalink-client from 2.7.7 to 2.9.7
- Bumped dotenv from 17.2.3 to 17.3.1

## [2.4.0] - 2025-03-15

### Added
- Multi-arch Docker builds (amd64, arm64)
- Trivy security scanning in CI
- Dependabot for npm, Docker, and GitHub Actions
- CODEOWNERS, CONTRIBUTING, CODE_OF_CONDUCT, SECURITY files

### Changed
- Rewrote README for clarity

[2.9.0]: https://github.com/albertgmz/BeatDock/compare/v2.8.0...v2.9.0
[2.7.4]: https://github.com/albertgmz/BeatDock/compare/v2.7.3...v2.7.4
[2.7.3]: https://github.com/albertgmz/BeatDock/compare/v2.7.1...v2.7.3
[2.7.1]: https://github.com/albertgmz/BeatDock/compare/v2.7.0...v2.7.1
[2.7.0]: https://github.com/albertgmz/BeatDock/compare/v2.6.0...v2.7.0
[2.6.0]: https://github.com/albertgmz/BeatDock/compare/v2.4.2...v2.6.0
[2.4.2]: https://github.com/albertgmz/BeatDock/compare/v2.4.0...v2.4.2
[2.4.0]: https://github.com/albertgmz/BeatDock/releases/tag/v2.4.0
