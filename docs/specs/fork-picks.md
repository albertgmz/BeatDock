# Seven picks from the ar2hh fork

Goal: bring seven improvements from ar2hh's fork to BeatDock, redesigned for our code, with our embeds and look unchanged.

## Acceptance criteria

1. **Query guard.** A link behind a source prefix (`ytsearch:http://127.0.0.1/x`, `link:`, `uri:`, `sp:`, nested prefixes, any case) gets the same checks as a bare link, in `/play`, `/search`, `/radio` and the web API. `ytsearch:never gonna` and song titles with a colon still work.
2. **No lost songs.** If the player is stopped while a song is being searched, the song still plays. Two requests in one server at the same time both end up in the queue. A search with no result leaves no idle player behind and does not join voice.
3. **Fallback.** A plain name with no result on the default platform is searched on YouTube Music, then SoundCloud. Links and prefixed queries are not. Applies to `/play`, `/search`, `/radio` and the web API. A failing fallback source reads as "no result", not as an error.
4. **Suggestions.** `/play` suggests songs while typing, from the server's history and a cached search. It respects `ALLOWED_ROLES`, never searches links or prefixed text, answers inside Discord's 3 seconds, and limits searches (typing pause, per person, total) so Lavalink is not flooded. Any failure gives an empty list.
5. **Commands.** `/remove <position>`, `/move <from> <to>` and `/seek <time>` (`1:30`, `90`, `1m30s`), with positions as `/queue` shows them, and clear refusals. `/help` lists the commands in an ordinary embed. The player message gets −10 s and +10 s buttons. −10 s stops at 0; +10 s past the end skips.
6. **Voice status.** A song status left by a crash or hard restart is cleared at the next start, even if `VOICE_CHANNEL_STATUS` was turned off meanwhile. Statuses written by people or other bots are never touched.
7. **Vote, off by default.** With `VOTE_SKIP=true` and 3 or more people listening, skip and stop need half of them (rounded up). Admins and whoever added the current song decide alone; nobody owns an autoplay song. Votes count only current listeners and reset with each song. `/back`, jumping in the queue and seeking past the end cannot get around it. The web panel does not vote. With the option off nothing changes.

Every new user-visible text is in all five locales. README, `.env.example`, `docs/setup.md` and the changelog cover what is new, with credit to ar2hh.

## Out of scope

Music channel, new cards and icons, progress bar, server manager by DM, removing `/invite`, `/replay`, new volume or autoplay buttons, new voice-channel requirements on existing commands while the vote is off.

## Files

`src/guards/query.ts`, `src/discord/{guildPlayer,suggestions,voiceStatus,playerMessage,router}.ts`, `src/commands/`, `src/interactions/`, `src/player/`, `src/settings/`, `src/config.ts`, `src/index.ts`, `locales/`.
