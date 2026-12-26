import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { RESTJSONErrorCodes } from "discord.js";
import type { Player } from "lavalink-client";
import { logger } from "../logger.ts";
import { fakeTrack } from "../testing/fakeLavalink.ts";
import { GUILD, type LavalinkHarness, startLavalinkHarness } from "../testing/lavalinkHarness.ts";
import { waitUntil } from "../testing/playerHarness.ts";
import { showVoiceStatus, statusText } from "./voiceStatus.ts";

const VOICE = "222222222222222222";
const OTHER_VOICE = "555555555555555555";
const SONG_A = "🎵 Song A - Fake Artist";

let harness: LavalinkHarness | undefined;

afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

const status = (channelId: string, text: string | null) => ({ path: `/channels/${channelId}/voice-status`, body: { status: text } });

const unanswered = () => new Promise(() => undefined);

// Discord's REST client and gateway are the boundary; the player and its events are real.
async function setup(titles: string[], answer: () => Promise<unknown> = () => Promise.resolve()) {
  harness = await startLavalinkHarness(titles.map((title) => fakeTrack(title)));
  const { manager } = harness;
  const sent: unknown[] = [];
  showVoiceStatus(manager, {
    put: (path, { body }) => {
      sent.push({ path, body });
      return answer();
    },
  });
  manager.options.sendToShard = (_guildId, { d }) => void sent.push(d.channel_id === null ? "leave" : "join");
  const player = manager.createPlayer({ guildId: GUILD, voiceChannelId: VOICE });
  return { harness, manager, player, sent };
}

const nextStart = (player: Player) => new Promise((resolve) => player.LavalinkManager.once("trackStart", resolve));

async function start(player: Player): Promise<void> {
  const { tracks } = await player.search({ query: "Fake Artist" }, { id: "1" });
  await player.queue.add(tracks);
  const started = nextStart(player);
  await player.play();
  await started;
}

function finishTrack({ fake }: LavalinkHarness): void {
  const playing = fake.players.get(GUILD);
  const track = playing?.track;
  if (playing) playing.track = null;
  fake.sendEvent({ op: "event", type: "TrackEndEvent", guildId: GUILD, track, reason: "finished" });
}

describe("voice channel status", () => {
  test("shows the song that starts, and the next one when it starts", async () => {
    const { harness, player, sent } = await setup(["Song A", "Song B"]);
    await start(player);
    const next = nextStart(player);
    finishTrack(harness);
    await next;
    expect(sent).toEqual([status(VOICE, SONG_A), status(VOICE, "🎵 Song B - Fake Artist")]);
  });

  test("is cleared when the queue ends", async () => {
    const { harness, player, sent } = await setup(["Song A"]);
    await start(player);
    finishTrack(harness);
    await waitUntil(() => sent.length === 2);
    expect(sent[1]).toEqual(status(VOICE, null));
  });

  test("follows the bot to another channel", async () => {
    const { player, sent, manager } = await setup(["Song A"]);
    await start(player);
    await manager.sendRawData({
      t: "VOICE_STATE_UPDATE",
      d: { guild_id: GUILD, user_id: "123456789012345678", channel_id: OTHER_VOICE, session_id: "s" },
    } as Parameters<typeof manager.sendRawData>[0]);
    expect(sent.slice(1)).toEqual([status(VOICE, null), status(OTHER_VOICE, SONG_A)]);
  });
});

describe("voice channel status when the bot leaves", () => {
  // Discord refuses the clear (403) once the bot is out of the channel.
  test("the bot leaves only after Discord has cleared it", async () => {
    const cleared = Promise.withResolvers<void>();
    const { player, sent } = await setup(["Song A"], () => cleared.promise);
    await start(player);
    const leaving = player.destroy();
    await Bun.sleep(10);
    expect(sent).toEqual([status(VOICE, SONG_A), status(VOICE, null)]);
    cleared.resolve();
    await leaving;
    expect(sent.at(-1)).toBe("leave");
  });

  test("the bot also waits for the clear of a queue that has just ended", async () => {
    const cleared = Promise.withResolvers<void>();
    const { harness, player, sent } = await setup(["Song A"], () => cleared.promise);
    await start(player);
    finishTrack(harness);
    await waitUntil(() => sent.length === 2);
    const leaving = player.destroy();
    await Bun.sleep(10);
    expect(sent).toEqual([status(VOICE, SONG_A), status(VOICE, null)]);
    cleared.resolve();
    await leaving;
    expect(sent.at(-1)).toBe("leave");
  });

  test("a Discord that never answers does not keep the bot in the channel", async () => {
    const { player, sent } = await setup(["Song A"], unanswered);
    await start(player);
    const before = performance.now();
    await player.destroy();
    expect(sent.at(-1)).toBe("leave");
    expect(performance.now() - before).toBeLessThan(2000);
  });

  test("a track that starts while the player is being destroyed shows nothing", async () => {
    const { harness, player, sent } = await setup(["Song A"], unanswered);
    await start(player);
    const { track } = harness.fake.players.get(GUILD) ?? {};
    const stopping = player.destroy();
    harness.fake.sendEvent({ op: "event", type: "TrackStartEvent", guildId: GUILD, track });
    await stopping;
    await Bun.sleep(10);
    expect(sent.slice(1)).toEqual([status(VOICE, null), "leave"]);
  });

  test("nothing is cleared when nothing was shown", async () => {
    const { player, sent } = await setup([]);
    await player.destroy();
    expect(sent).toEqual(["leave"]);
  });
});

describe("voice channel status errors", () => {
  test("a missing permission is a warning, once per server", async () => {
    const warn = spyOn(logger, "warn").mockImplementation(() => undefined);
    try {
      const refusal = Object.assign(new Error("Missing Permissions"), { code: RESTJSONErrorCodes.MissingPermissions });
      const { player, sent } = await setup(["Song A"], () => Promise.reject(refusal));
      await start(player);
      await start(player);
      await Bun.sleep(5);
      expect(sent).toHaveLength(2);
      expect(warn.mock.calls).toHaveLength(1);
      expect(String(warn.mock.calls[0]?.[0])).toContain("Set Voice Channel Status");
      expect(String(warn.mock.calls[0]?.[0])).toContain(GUILD);
    } finally {
      warn.mockRestore();
    }
  });

  test("any other error is not a warning", async () => {
    const warn = spyOn(logger, "warn").mockImplementation(() => undefined);
    try {
      const { player, sent } = await setup(["Song A"], () => Promise.reject(new Error("socket hang up")));
      await start(player);
      await Bun.sleep(5);
      expect(sent).toHaveLength(1);
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });
});

describe("voice channel status text", () => {
  test.each([
    ["the artist follows the title", { title: "Karma Police", author: "Radiohead" }, "🎵 Karma Police - Radiohead"],
    ["an artist already in the title is not repeated", { title: "Radiohead - Karma Police", author: "radiohead" }, "🎵 Radiohead - Karma Police"],
    ["without an artist, only the title", { title: "Karma Police", author: "" }, "🎵 Karma Police"],
  ])("%s", (_name, info, expected) => {
    expect(statusText(info)).toBe(expected);
  });

  test("fits Discord's 500 characters", () => {
    const text = statusText({ title: "x".repeat(600), author: "Radiohead" });
    expect(text).toHaveLength(500);
    expect(text.endsWith("…")).toBe(true);
  });
});
