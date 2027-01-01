# The bot's own name (PR #191)

Goal: people who host BeatDock see their own bot's name everywhere, and can hide the links to this project.

## Acceptance criteria
1. `/about`, `/invite`, `/status` and the welcome message show the bot's Discord username in all five languages.
2. The web panel shows that username in the page title, on the sign-in screen and in the header. A name with HTML characters or `$&` is shown as plain text and cannot inject markup.
3. The OpenAPI title is `<username> API`, and the MCP server reports the username as its `serverInfo.name`.
4. The name is read on each request, so renaming the bot needs no restart. Before Discord has sent the bot's user, it is `BeatDock`.
5. `HIDE_PROJECT_LINKS=true` removes the GitHub buttons from `/about` and the welcome message. Without it they stay as they are today.
6. The variable is in `.env.example`, the README table, `docs/setup.md` and the changelog.

## Out of scope
The mascot and logo, container, volume and database names, browser storage keys, and the `BeatDock/<version>` user agent sent to the lyrics service.

## Files
`src/config.ts`, `src/commands/about.ts`, `src/commands/lyrics.ts`, `src/events/guildCreate.ts`, `src/api/{server,openapi,webPanel,routes}.ts`, `src/api/panel/index.html`, `src/mcp/{handler,modern}.ts`, `locales/`, their tests.
