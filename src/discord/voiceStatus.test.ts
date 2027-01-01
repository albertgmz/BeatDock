import { Database } from "bun:sqlite";
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { EventEmitter } from "node:events";
import { type Client, RESTJSONErrorCodes } from "discord.js";
import type { Player } from "lavalink-client";
import { logger } from "../logger.ts";
import { openVoiceStatuses, type VoiceStatusStore } from "../settings/voiceStatuses.ts";
import { fakeTrack } from "../testing/fakeLavalink.ts";
import { GUILD, type LavalinkHarness, startLavalinkHarness } from "../testing/lavalinkHarness.ts";
import { waitUntil } from "../testing/playerHarness.ts";
import { cleanUpVoiceStatus, showVoiceStatus, statusText, VoiceStatus } from "./voiceStatus.ts";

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
async function setup(titles: string[], answer: () => Promise<unknown> = () => Promise.resolve(), store = openVoiceStatuses(new Database(":memory:", { strict: true }))) {
  harness = await startLavalinkHarness(titles.map((title) => fakeTrack(title)));
  const { manager } = harness;
  const sent: unknown[] = [];
  const status = new VoiceStatus(
    {
      put: (path, { body }) => {
        sent.push({ path, body });
        return answer();
      },
    },
    store,
  );
  showVoiceStatus(manager, status);
  manager.options.sendToShard = (_guildId, { d }) => void sent.push(d.channel_id === null ? "leave" : "join");
  const player = manager.createPlayer({ guildId: GUILD, voiceChannelId: VOICE });
  return { harness, manager, player, sent, voice: status, store };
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

const BOT = "123456789012345678";
const refusal = (code: number) => () => Promise.reject(Object.assign(new Error("refused"), { code }));
const memoryStore = () => openVoiceStatuses(new Database(":memory:", { strict: true }));

// What the last run left: one status written to VOICE.
function leftover(text = SONG_A): VoiceStatusStore {
  const store = memoryStore();
  store.add({ guildId: GUILD, channelId: VOICE, status: text });
  return store;
}

// A started bot: Discord's gateway and REST are the boundary.
function restart(store: VoiceStatusStore, { answer = (): Promise<unknown> => Promise.resolve(), channels = [VOICE], available = true, member = true, voice = undefined as VoiceStatus | undefined } = {}) {
  const sent: unknown[] = [];
  const asked: unknown[] = [];
  const client = new EventEmitter();
  const guild = { id: GUILD, available, channels: { cache: new Set(channels) }, shard: { send: (payload: unknown) => void asked.push(payload) } };
  const status =
    voice ??
    new VoiceStatus(
      {
        put: (path, { body }) => {
          sent.push({ path, body });
          return answer();
        },
      },
      store,
    );
  cleanUpVoiceStatus(Object.assign(client, { user: { id: BOT }, guilds: { cache: new Map(member ? [[GUILD, guild]] : []) } }) as unknown as Client, status);
  client.emit("clientReady");
  const report = async (entries: { id: string; status?: string | null }[]) => {
    client.emit("raw", { t: "CHANNEL_INFO", d: { guild_id: GUILD, channels: entries } });
    await Bun.sleep(5);
  };
  const joins = (channelId: string, from: string | null = null) => client.emit("voiceStateUpdate", { channelId: from }, { id: BOT, channelId, guild });
  return { client, guild, sent, asked, report, joins };
}

const ASK = { op: 43, d: { guild_id: GUILD, fields: ["status"] } };
const channelsWithRows = (store: VoiceStatusStore) => store.ofGuild(GUILD).map((row) => row.channelId);

describe("voice channel status rows", () => {
  test("is saved before Discord is asked, and dropped once Discord has cleared it", async () => {
    const store = memoryStore();
    const saved: string[][] = [];
    const { player } = await setup(["Song A"], () => Promise.resolve(saved.push(channelsWithRows(store))), store);
    await start(player);
    expect(saved).toEqual([[VOICE]]);
    await player.destroy();
    expect(channelsWithRows(store)).toEqual([]);
  });

  test("stays when Discord does not clear it", async () => {
    const { player, store } = await setup(["Song A"], () => Promise.reject(new Error("socket hang up")));
    await start(player);
    await player.destroy();
    expect(channelsWithRows(store)).toEqual([VOICE]);
  });

  test("remembers the text Discord accepted when a later one fails", async () => {
    let calls = 0;
    const { harness, player, store } = await setup(["Song A", "Song B"], () => (calls++ ? Promise.reject(new Error("down")) : Promise.resolve()));
    await start(player);
    const next = nextStart(player);
    finishTrack(harness);
    await next;
    expect(store.ofGuild(GUILD)).toEqual([{ channelId: VOICE, status: "🎵 Song B - Fake Artist", accepted: SONG_A }]);
  });
});

describe("voice channel status left by the last run", () => {
  test("is cleared when Discord still shows our text", async () => {
    const store = leftover();
    const { sent, asked, report } = restart(store);
    expect(asked).toEqual([ASK]);
    expect(sent).toEqual([]);
    await report([{ id: VOICE, status: SONG_A }]);
    expect(sent).toEqual([status(VOICE, null)]);
    expect(channelsWithRows(store)).toEqual([]);
  });

  test("is cleared when the crash came before Discord showed the newest text", async () => {
    const store = leftover();
    store.accept(VOICE, SONG_A);
    store.add({ guildId: GUILD, channelId: VOICE, status: "🎵 Song B" });
    const { sent, report } = restart(store);
    await report([{ id: VOICE, status: SONG_A }]);
    expect(sent).toEqual([status(VOICE, null)]);
  });

  test.each([
    ["someone else's text", "Movie night"],
    ["no status", null],
  ])("%s is not touched, and the row goes", async (_name, current) => {
    const store = leftover();
    const { sent, report } = restart(store);
    await report([{ id: VOICE, status: current }]);
    expect(sent).toEqual([]);
    expect(channelsWithRows(store)).toEqual([]);
  });

  test("a channel Discord says nothing about keeps its row", async () => {
    const store = leftover();
    const { sent, report } = restart(store);
    await report([]);
    expect(sent).toEqual([]);
    expect(channelsWithRows(store)).toEqual([VOICE]);
  });

  test("a channel without a row of ours is never cleared", async () => {
    const { sent, report } = restart(leftover());
    await report([{ id: OTHER_VOICE, status: SONG_A }]);
    expect(sent).toEqual([]);
  });
});

describe("voice channel status rows that cannot be cleared yet or ever", () => {
  test("a missing permission keeps the row, quietly, and it is tried again when the bot joins that channel", async () => {
    const warn = spyOn(logger, "warn").mockImplementation(() => undefined);
    try {
      const store = leftover();
      let answer: () => Promise<unknown> = refusal(RESTJSONErrorCodes.MissingPermissions);
      const { sent, asked, report, joins } = restart(store, { answer: () => answer() });
      await report([{ id: VOICE, status: SONG_A }]);
      expect(channelsWithRows(store)).toEqual([VOICE]);
      expect(warn).not.toHaveBeenCalled();
      joins(OTHER_VOICE);
      joins(VOICE, VOICE);
      expect(asked).toHaveLength(1);
      answer = () => Promise.resolve();
      joins(VOICE);
      expect(asked).toEqual([ASK, ASK]);
      await report([{ id: VOICE, status: SONG_A }]);
      expect(sent).toHaveLength(2);
      expect(channelsWithRows(store)).toEqual([]);
    } finally {
      warn.mockRestore();
    }
  });

  test("a deleted channel that Discord reports as unknown drops the row", async () => {
    const store = leftover();
    const { report } = restart(store, { answer: refusal(RESTJSONErrorCodes.UnknownChannel) });
    await report([{ id: VOICE, status: SONG_A }]);
    expect(channelsWithRows(store)).toEqual([]);
  });

  test.each([
    ["the channel is gone", { channels: [] }],
    ["the bot was removed while offline", { member: false }],
  ])("%s: the row goes without asking", (_name, options) => {
    const store = leftover();
    const { asked } = restart(store, options);
    expect(asked).toEqual([]);
    expect(channelsWithRows(store)).toEqual([]);
  });

  test("a server that is down keeps its row", () => {
    const store = leftover();
    const { asked } = restart(store, { available: false });
    expect(asked).toEqual([]);
    expect(channelsWithRows(store)).toEqual([VOICE]);
  });

  test("the rows go when the bot is removed", () => {
    const store = leftover();
    const { client } = restart(store);
    client.emit("guildDelete", { id: GUILD });
    expect(channelsWithRows(store)).toEqual([]);
  });

  test("a song already playing again there keeps its status", async () => {
    const store = leftover();
    const { player, sent, voice } = await setup(["Song A"], undefined, store);
    await start(player);
    const after = restart(store, { voice });
    await after.report([{ id: VOICE, status: SONG_A }]);
    expect(sent).toEqual([status(VOICE, SONG_A)]);
    expect(channelsWithRows(store)).toEqual([VOICE]);
  });
});

test("a server that was down at the start is asked about once it is back", () => {
  const { client, guild, asked } = restart(leftover(), { available: false });
  guild.available = true;
  client.emit("guildAvailable", guild);
  expect(asked).toEqual([ASK]);
});
