import { afterEach, describe, expect, test } from "bun:test";
import { MessageFlags } from "discord.js";
import { GUILD, type PlayerHarness, startPlayerHarness, VOICE, waitUntil } from "../testing/playerHarness.ts";
import { contents, embedOf, ephemeralReply as ephemeral, playbackStub } from "../testing/playbackStubs.ts";
import { playback, playbackCommands } from "./playback.ts";

let harness: PlayerHarness | undefined;

afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

async function start(titles: string[], options?: { idle?: boolean }): Promise<PlayerHarness> {
  harness = await startPlayerHarness(titles, options);
  return harness;
}

describe("command definitions", () => {
  test("keep the 2.x names, descriptions and options", () => {
    expect(playbackCommands.map((command) => command.data.toJSON())).toMatchObject([
      { name: "pause", description: "Pauses or resumes playback.", options: [] },
      { name: "skip", description: "Skips the current song.", options: [] },
      { name: "back", description: "Goes back to the previous song.", options: [] },
      { name: "stop", description: "Stops playback and clears the queue.", options: [] },
      { name: "shuffle", description: "Shuffles the queue.", options: [] },
      { name: "loop", description: "Toggle loop mode for the current track or queue.", options: [] },
      {
        name: "volume",
        description: "Adjusts the playback volume.",
        options: [{ name: "level", description: "Volume level (1-100)", type: 4, required: true, min_value: 1, max_value: 100 }],
      },
      { name: "clear", description: "Clears the queue.", options: [] },
      { name: "autoplay", description: "Toggle autoplay mode to automatically play related songs.", options: [] },
      { name: "queue", description: "Displays the song queue.", options: [] },
      { name: "nowplaying", description: "Shows information about the currently playing song.", options: [] },
    ]);
  });
});

describe("player checks", () => {
  test("every command answers NOTHING_PLAYING in a guild without a player", async () => {
    const h = await start([], { idle: true });
    for (const command of Object.values(playback)) {
      const interaction = playbackStub({ guildId: "999999999999999999" });
      await command.execute(interaction, h.ctx);
      expect(interaction.calls).toEqual([ephemeral(h.ctx.t("NOTHING_PLAYING"))]);
    }
  });

  test("every command answers LAVALINK_UNAVAILABLE while Lavalink is down", async () => {
    const h = await start([], { idle: true });
    const ctx = { ...h.ctx, lavalink: { ...h.ctx.lavalink, isAvailable: () => false } };
    for (const command of Object.values(playback)) {
      const interaction = playbackStub();
      await command.execute(interaction, ctx);
      expect(interaction.calls).toEqual([ephemeral(h.ctx.t("LAVALINK_UNAVAILABLE"))]);
    }
  });

  test("shuffle, clear and queue need a queued track; the others do not", async () => {
    const h = await start(["Song A"]);
    for (const command of [playback.shuffle, playback.clear, playback.queue]) {
      const interaction = playbackStub();
      await command.execute(interaction, h.ctx);
      expect(interaction.calls).toEqual([ephemeral(h.ctx.t("QUEUE_EMPTY"))]);
    }
    const interaction = playbackStub();
    await playback.pause.execute(interaction, h.ctx);
    expect(interaction.calls).toEqual([ephemeral(h.ctx.t("PAUSED"))]);
  });

  test("commands work from outside the player's voice channel, as in 2.x", async () => {
    const h = await start(["Song A"]);
    const interaction = playbackStub({ voiceChannelId: null });
    await playback.pause.execute(interaction, h.ctx);
    expect(interaction.calls).toEqual([ephemeral(h.ctx.t("PAUSED"))]);
    expect(h.player.paused).toBe(true);
  });
});

describe("/volume", () => {
  test("sets the level option and confirms it", async () => {
    const h = await start(["Song A"]);
    const interaction = playbackStub({ level: 42 });
    await playback.volume.execute(interaction, h.ctx);
    expect(interaction.calls).toEqual([ephemeral("🔊 Volume set to **42%**")]);
    expect(h.player.volume).toBe(42);
  });
});

describe("/stop", () => {
  test("without 24/7 it leaves voice", async () => {
    const h = await start(["Song A", "Song B"]);
    const interaction = playbackStub();
    await playback.stop.execute(interaction, h.ctx);

    expect(interaction.calls).toEqual([ephemeral(h.ctx.t("STOPPED_PLAYBACK"))]);
    expect(h.ctx.lavalink.manager.getPlayer(GUILD)).toBeUndefined();
    expect(h.fake.players.has(GUILD)).toBe(false);
  });

  test("with 24/7 on it stops playback and clears the queue but stays in voice", async () => {
    const h = await start(["Song A", "Song B"]);
    h.ctx.settings.setAlwaysOn(GUILD, true, { voiceChannelId: VOICE, textChannelId: "333333333333333333" });
    h.ctx.state.setAutoplay(GUILD, true);
    const interaction = playbackStub();
    await playback.stop.execute(interaction, h.ctx);

    expect(interaction.calls).toEqual([ephemeral(h.ctx.t("STOPPED_PLAYBACK"))]);
    expect(h.ctx.lavalink.manager.getPlayer(GUILD)).toBe(h.player);
    expect(h.player.queue.tracks).toEqual([]);
    expect(h.fake.players.get(GUILD)?.track).toBeNull();
    expect(h.fake.requests.some((r) => r.method === "DELETE")).toBe(false);
    expect(h.ctx.state.isAutoplay(GUILD)).toBe(false);
  });
});

describe("/back", () => {
  test("names the previous track with its markdown escaped", async () => {
    const title = "**Bold** [x](https://evil.example) `c` ~~s~~ ||p|| > q";
    const h = await start([title, "Song B"]);
    await playback.skip.execute(playbackStub(), h.ctx);
    await waitUntil(() => h.fake.players.get(h.player.guildId)?.track?.info.title === "Song B");

    const interaction = playbackStub();
    await playback.back.execute(interaction, h.ctx);
    const [reply] = contents(interaction.calls);
    expect(reply).toContain("\\*\\*Bold\\*\\* \\[x\\]\\(https://evil.example\\) \\`c\\` \\~\\~s\\~\\~ \\|\\|p\\|\\| \\> q");
    expect(reply).not.toContain(title);
  });
});

describe("/nowplaying", () => {
  test("shows the player embed with the loop mode as an extra field", async () => {
    const h = await start(["Song A", "Song B"]);
    await h.player.setRepeatMode("track");
    const interaction = playbackStub();
    await playback.nowplaying.execute(interaction, h.ctx);

    const [call] = interaction.calls;
    expect(call?.method).toBe("reply");
    expect(call?.options.flags).toBe(MessageFlags.Ephemeral);
    const embed = embedOf(call?.options);
    expect(embed?.description).toContain("Song A");
    expect(embed?.fields?.at(-1)).toEqual({ name: "Loop Mode", value: "🔂 Track", inline: true });
  });

  test("leaves the loop field out when loop is off", async () => {
    const h = await start(["Song A"]);
    const interaction = playbackStub();
    await playback.nowplaying.execute(interaction, h.ctx);
    const names = embedOf(interaction.calls[0]?.options)?.fields?.map((field) => field.name);
    expect(names).not.toContain("Loop Mode");
  });

  test("an idle player answers NOTHING_PLAYING", async () => {
    const h = await start(["Song A"], { idle: true });
    const interaction = playbackStub();
    await playback.nowplaying.execute(interaction, h.ctx);
    expect(interaction.calls).toEqual([ephemeral(h.ctx.t("NOTHING_PLAYING"))]);
  });
});

describe("/queue", () => {
  test("replies ephemerally with the first page", async () => {
    const h = await start(["Song A", "Song B"]);
    const interaction = playbackStub();
    await playback.queue.execute(interaction, h.ctx);

    const [call] = interaction.calls;
    expect(call?.method).toBe("reply");
    expect(call?.options.flags).toBe(MessageFlags.Ephemeral);
    expect(embedOf(call?.options)).toMatchObject({ title: "Queue • 1 tracks", footer: { text: "Page 1/1" } });
    expect(call?.options.components).toHaveLength(1);
  });
});
