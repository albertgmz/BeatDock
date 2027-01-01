import { afterEach, describe, expect, test } from "bun:test";
import { MessageFlags } from "discord.js";
import { type PlayerHarness, startPlayerHarness } from "../testing/playerHarness.ts";
import { contents, embedOf, playbackStub } from "../testing/playbackStubs.ts";
import { handlePlayerButton, playerComponents } from "./player.ts";

let harness: PlayerHarness | undefined;

afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

async function start(titles: string[]): Promise<PlayerHarness> {
  harness = await startPlayerHarness(titles);
  return harness;
}

async function press(h: PlayerHarness, action: string, voiceChannelId?: string | null) {
  const interaction = playbackStub({ customId: `player:${action}`, voiceChannelId });
  await handlePlayerButton(interaction, h.ctx);
  return interaction.calls;
}

describe("player buttons", () => {
  test("are handled under the player prefix", () => {
    expect(playerComponents).toEqual([{ prefix: "player", handle: handlePlayerButton }]);
  });

  test("need the member in the player's voice channel", async () => {
    const h = await start(["Song A"]);
    for (const channel of [null, "555555555555555555"]) {
      expect(contents(await press(h, "playpause", channel))).toEqual([h.ctx.t("NOT_IN_VOICE")]);
    }
    expect(h.player.paused).toBe(false);
  });

  test("without a player answer NOTHING_PLAYING", async () => {
    const h = await start([]);
    const interaction = playbackStub({ customId: "player:skip", guildId: "999999999999999999" });
    await handlePlayerButton(interaction, h.ctx);
    expect(contents(interaction.calls)).toEqual([h.ctx.t("NOTHING_PLAYING")]);
  });

  test("each button runs its action and answers ephemerally with the result", async () => {
    const h = await start(["Song A"]);
    const answers: (string | null | undefined)[] = [];
    for (const action of ["playpause", "playpause", "loop", "shuffle", "clear", "skip", "back", "stop"]) {
      const calls = await press(h, action);
      expect(calls.map((call) => [call.method, call.options.flags])).toEqual([["reply", MessageFlags.Ephemeral]]);
      answers.push(...contents(calls));
    }
    const { t } = h.ctx;
    expect(answers).toEqual([
      t("PAUSED"),
      t("RESUMED"),
      t("LOOP_TRACK_ENABLED"),
      t("QUEUE_EMPTY"),
      t("QUEUE_EMPTY"),
      t("QUEUE_EMPTY"),
      t("NO_PREVIOUS_SONG"),
      t("STOPPED_PLAYBACK"),
    ]);
    expect(h.ctx.lavalink.manager.getPlayer(h.player.guildId)).toBeUndefined();
  });

  test("stop in a 24/7 guild stops playback and empties the queue but stays in voice", async () => {
    const h = await start(["Song A", "Song B"]);
    h.ctx.settings.setAlwaysOn(h.player.guildId, true);

    expect(contents(await press(h, "stop"))).toEqual([h.ctx.t("STOPPED_PLAYBACK")]);

    expect(h.ctx.lavalink.manager.getPlayer(h.player.guildId)).toBe(h.player);
    expect(h.player.queue.tracks).toEqual([]);
    expect(h.fake.players.get(h.player.guildId)?.track).toBeNull();
    expect(h.fake.requests.some((r) => r.method === "DELETE")).toBe(false);
  });

  test("the queue button shows the first queue page ephemerally", async () => {
    const h = await start(["Song A", "Song B"]);
    const [call] = await press(h, "queue");
    expect(call?.method).toBe("reply");
    expect(call?.options.flags).toBe(MessageFlags.Ephemeral);
    expect(embedOf(call?.options)?.title).toBe("Queue • 1 tracks");
  });

  test("the queue button on an empty queue answers QUEUE_EMPTY", async () => {
    const h = await start(["Song A"]);
    expect(contents(await press(h, "queue"))).toEqual([h.ctx.t("QUEUE_EMPTY")]);
  });
});

describe("player buttons", () => {
  test("unknown actions are ignored", async () => {
    const h = await start(["Song A"]);
    expect(await press(h, "constructor")).toEqual([]);
    expect(await press(h, "")).toEqual([]);
  });
});
