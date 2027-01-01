# Set up BeatDock: a guide for assistants

BeatDock is a Discord music bot that a person runs on their own machine with Docker. This guide is for an assistant that helps a beginner set it up.

## Rules

- Give one step at a time. Wait until the person confirms that it worked.
- **Never ask for the bot token.** The person types it into `.env` themselves. If they paste it in the chat, tell them to reset it in the Developer Portal and use the new one.
- Never print or read `.env`. Do not run `cat .env`, `docker compose config`, `docker inspect` or anything else that shows the token.
- If you can run commands yourself, ask before each one. Leave the token to the person.
- The commands are for a Linux or macOS terminal. On another system, do the same step with its own tools.
- After step 3, run every command inside the `beatdock` folder.

## 1. Check Docker

```bash
docker --version
docker compose version
docker ps
```

**It worked if:** the first two commands print a version and `docker ps` prints a table, even an empty one.

**If not:** install Docker from <https://docs.docker.com/get-docker/>, start it and try again.

## 2. Create the bot in Discord

The person does this in the browser:

1. Open <https://discord.com/developers/applications> and create an application.
2. Open the bot's settings.
3. Turn on all 3 **Privileged Gateway Intents**: Presence, Server Members and Message Content. Save.
4. Copy the bot token and keep it private. It is needed in step 3.

**It worked if:** the three switches are on after a page reload, and the person says they have the token. They must not show it to you.

## 3. Make the folder and the `.env` file

```bash
mkdir beatdock && cd beatdock
```

If the folder already exists, enter it and check for an old `.env` with `ls -a`. Do not overwrite one without asking: it may hold a working token.

Create `.env` with a placeholder:

```bash
cat > .env <<'EOF'
TOKEN=your_discord_bot_token
LAVALINK_HOST=lavalink
LAVALINK_PORT=2333
LAVALINK_PASSWORD=youshallnotpass
EOF
```

Now ask the person to open `.env` in a text editor, replace `your_discord_bot_token` with their token and save. The three `LAVALINK_` lines stay as they are. They connect the bot to the music server that comes with it.

Check that the token is there and well written, without showing the file:

```bash
grep -cE '^TOKEN=[A-Za-z0-9._-]{50,}[[:space:]]*$' .env
```

It only prints a count, never the token.

**It worked if:** the command prints `1`.

**If it prints `0`:** the token is not saved, or the line is broken. It must be `TOKEN=` and the token right after it, with no quotes, spaces or `<>`. Do not run any `docker compose` command until it prints `1`: with a broken line, Docker can show the token in its error.

## 4. Download the two files

```bash
curl -fsSLO https://raw.githubusercontent.com/albertgmz/BeatDock/v3.2.1/docker-compose.yml
curl -fsSLO https://raw.githubusercontent.com/albertgmz/BeatDock/v3.2.1/application.yml
ls
```

**It worked if:** `curl` prints nothing, and `ls` shows `docker-compose.yml` and `application.yml`.

## 5. Start it

```bash
docker compose up -d
```

The first start downloads the images. The bot waits until the music server is ready.

**It worked if:** the command ends without an error and lists `beatdock`, `beatdock-lavalink` and `beatdock-bgutil` as started or healthy.

## 6. Check it

```bash
docker compose ps
docker compose logs --tail 50 bot
```

**It worked if:** `docker compose ps` shows the three containers as `Up`, and the log of the bot has these lines:

- `Bot ready as` and the name of the bot
- `Using local Lavalink server`
- `Lavalink node connected successfully`
- `Successfully registered` and a number of commands

## 7. Invite the bot

```bash
docker compose logs bot | grep "Invite URL"
```

The person opens that link in the browser, picks their server and accepts. The link is safe to share: it does not contain the token.

**It worked if:** the bot is in the member list of the server.

## 8. Play a song

The person joins a voice channel in Discord and types `/play` with the name of a song.

**It worked if:** the bot joins the channel and the music plays. The setup is done. Steps 9 and 10 are optional: ask the person if they want them.

Other commands to try: `/help` lists them all, `/radio` adds songs like the current one, `/queue` shows what comes next and `/247` keeps the bot in the channel.

## 9. Optional: turn on the control panel

The bot has a control panel for the browser. It shows what plays in every server, the queue, the history and the statistics of the last 30 days. It needs an access token of its own. **That token controls the bot in every server: never ask for it and never print it**, like the bot token.

Create the token. This saves it in `.env` without showing it:

```bash
grep -q '^API_TOKEN=.' .env || printf '\nAPI_TOKEN=%s\n' "$(openssl rand -hex 32)" >> .env
```

Open the port, only for this computer. If there is already a `docker-compose.override.yml`, add these settings to it by hand instead: the command replaces the file.

```bash
cat > docker-compose.override.yml <<'EOF'
services:
  bot:
    environment:
      - API_HOST=0.0.0.0
    ports:
      - "127.0.0.1:38417:38417"
EOF
docker compose up -d --force-recreate
```

Now the person opens `.env` in a text editor, copies the value after `API_TOKEN=`, opens <http://127.0.0.1:38417/> and pastes it there.

**It worked if:** the panel shows the servers of the bot.

**If the page does not open:** the browser must be on the computer that runs the bot. If the bot runs on another one, run `ssh -L 38417:127.0.0.1:38417 user@that-computer` on your own computer and open the same address. Do not remove `127.0.0.1` from the file: without HTTPS in front of it, anybody on the way can read the token.

## 10. Optional: control the bot from an AI app

The bot is also an MCP server, on the same port and with the same token. Do step 9 first. Then add this to the MCP settings of the app:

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

The person saves the value of `API_TOKEN` as the environment variable `BEATDOCK_API_TOKEN`, or in the place the app has for secrets. They must not paste it in the chat.

If the app supports agent skills, copy the folder [`skills/beatdock`](https://github.com/albertgmz/BeatDock/tree/main/skills/beatdock) into its skills folder. It explains the tools and when to ask before acting.

**It worked if:** the app lists the tools of `beatdock` and answers "what is playing?".

## Optional settings

Each one is a line in `.env`. Recreate the containers after a change, as below.

| Line | What it does |
|---|---|
| `VOICE_CHANNEL_STATUS=true` | Shows the current song under the name of the voice channel. The bot needs the "Set Voice Channel Status" permission. The link of step 7 gives it. If the bot was invited before version 3.1.1, open the link again. |
| `SPONSORBLOCK_ENABLED=true` | Skips the sponsor parts of YouTube videos. The music server asks <https://sponsor.ajay.app> about each video. |
| `AUTOPLAY_DEFAULT=true` | Adds related songs when the queue ends. |
| `DEFAULT_LANGUAGE=es` | Language of the bot: `en`, `es`, `tr`, `it` or `pt-BR`. |
| `ALLOWED_ROLES=` and role IDs with commas | Only those roles and the administrators can use the bot. |
| `VOTE_SKIP=true` | With 3 or more people listening, half of them must agree to skip or stop a song. Administrators and whoever added the song decide alone. |
| `HIDE_PROJECT_LINKS=true` | Removes the GitHub buttons from `/about` and the welcome message. |

## Common problems

After any change to `.env` or `application.yml`, recreate the containers. A plain restart is not enough.

```bash
docker compose up -d --force-recreate
```

| What you see | What to do |
|---|---|
| `docker compose ps` shows `beatdock` as restarting | Read `docker compose logs --tail 50 bot`. The line `Failed to start bot:` says why. |
| `Failed to start bot:` and a message about the token | The person copies the token again from the Developer Portal into `.env`. Repeat the check of step 3, then recreate the containers. |
| `Failed to start bot:` and the name of a setting | That line in `.env` is missing or wrong. Fix it and recreate the containers. |
| `No local Lavalink configured` in the log of the bot | One of the three `LAVALINK_` lines is missing in `.env`. Add them as in step 3 and recreate the containers. |
| `beatdock-lavalink` is not healthy | Wait a minute: it needs time to start. Then read `docker compose logs --tail 50 lavalink`. |
| `Failed to deploy commands:` in the log of the bot | Discord did not accept the commands. The rest of the line says why. |
| The bot says "You must be in a voice channel to use this command." | Join a voice channel first, then use `/play`. |
| No YouTube song plays | See below. |
| `VOICE_CHANNEL_STATUS` is on and no song shows under the channel | Give the role of the bot the "Set Voice Channel Status" permission. |
| `Lavalink plugin drift:` in the log of the bot, or the bot says its music server is set up for another version | `application.yml` is from another version. Update as in "Everyday commands". |
| No sound on a Raspberry Pi 5 | See below. |

### No YouTube song plays

YouTube sometimes blocks the music server. Check it:

```bash
docker compose logs lavalink | grep -iE "AllClientsFailedException|Sign in to confirm|requires login"
```

If this prints lines, YouTube is blocking it. Until a new version fixes it, use SoundCloud: add this line to `.env` and recreate the containers.

```env
DEFAULT_SEARCH_PLATFORM=scsearch
```

Autoplay does not work while SoundCloud is the default.

### No sound on a Raspberry Pi 5

```bash
getconf PAGE_SIZE
```

If the result is not `4096`, add `kernel=kernel8.img` under `[all]` in `/boot/firmware/config.txt`. Then reboot and start the containers again.

## Everyday commands

```bash
docker compose logs -f     # Read the logs. Ctrl+C to leave
docker compose restart     # Restart
docker compose down        # Stop
```

To update, download the two files again as in step 4, with the new version in the address (the [releases](https://github.com/albertgmz/BeatDock/releases) list them). `.env` and `docker-compose.override.yml` stay as they are. If the person changed `docker-compose.yml` or `application.yml` by hand, keep a copy first. Then run:

```bash
docker compose pull && docker compose up -d --force-recreate
```

Before you update, get the new `docker-compose.yml` and `application.yml` from the [latest release](https://github.com/albertgmz/BeatDock/releases/latest). `docker compose pull` does not update them. If you edited yours, copy your changes into the new files.

All other settings are in the [README](https://github.com/albertgmz/BeatDock#configuration).
