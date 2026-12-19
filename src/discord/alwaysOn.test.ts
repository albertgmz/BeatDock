import { afterEach, describe, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { type Client, Collection } from "discord.js";
import { openDatabase } from "../db.ts";
import { openGuildSettings } from "../settings/store.ts";
import { fakeTrack } from "../testing/fakeLavalink.ts";
import { GUILD, type LavalinkHarness, startLavalinkHarness, testContext } from "../testing/lavalinkHarness.ts";
import { waitUntil } from "../testing/playerHarness.ts";
import { joinableVoiceChannel, joinIdle, rejoinAfterErrorDestroy, rejoinAlwaysOn, rejoinIfPending, rememberChannels } from "./alwaysOn.ts";

const OTHER = "999999999999999999";
const GONE = "888888888888888888";
const VOICE = "222222222222222222";
const TEXT = "333333333333333333";

let harness: LavalinkHarness | undefined;
let db: Database | undefined;

afterEach(async () => {
  await harness?.close();
  harness = undefined;
  db?.close();
  db = undefined;
});

async function start() {
  harness = await startLavalinkHarness([]);
  db = openDatabase(":memory:");
  const gateway: unknown[] = [];
  harness.manager.options.sendToShard = (_guildId, payload) => void gateway.push(payload);
  const ctx = { ...testContext(harness.manager), settings: openGuildSettings(db) };
  return { ctx, gateway, manager: harness.manager };
}

describe("rejoinAlwaysOn", () => {
  test("joins the stored channel of every 24/7 guild it can, and keeps the setting of the rest", async () => {
    const { ctx, gateway, manager } = await start();
    ctx.settings.setAlwaysOn(GUILD, true, { voiceChannelId: VOICE, textChannelId: TEXT });
    ctx.settings.setAlwaysOn(OTHER, true, { voiceChannelId: GONE, textChannelId: TEXT });
    ctx.settings.setAlwaysOn("777777777777777777", true);

    await rejoinAlwaysOn(ctx, (voiceChannelId) => voiceChannelId === VOICE);

    expect(manager.getPlayer(GUILD)).toMatchObject({ voiceChannelId: VOICE, textChannelId: TEXT, volume: 80 });
    expect(manager.getPlayer(GUILD)?.queue.current).toBeNull();
    expect(gateway).toEqual([{ op: 4, d: { guild_id: GUILD, channel_id: VOICE, self_mute: false, self_deaf: true } }]);
    expect(manager.getPlayer(OTHER)).toBeUndefined();
    expect(ctx.settings.get(OTHER)).toEqual({ alwaysOn: true, voiceChannelId: GONE, textChannelId: TEXT });
    expect(manager.getPlayer("777777777777777777")).toBeUndefined();
  });
});

describe("rememberChannels", () => {
  test("a 24/7 guild's bot moving to another channel updates the stored channels", async () => {
    const { ctx, manager } = await start();
    ctx.settings.setAlwaysOn(GUILD, true, { voiceChannelId: VOICE, textChannelId: TEXT });
    manager.createPlayer({ guildId: GUILD, voiceChannelId: VOICE, textChannelId: "444444444444444444" });

    rememberChannels(ctx, GUILD, "555555555555555555");

    expect(ctx.settings.get(GUILD)).toEqual({ alwaysOn: true, voiceChannelId: "555555555555555555", textChannelId: "444444444444444444" });
  });

  test("other guilds store nothing", async () => {
    const { ctx } = await start();
    rememberChannels(ctx, GUILD, "555555555555555555");
    expect(ctx.settings.get(GUILD)).toEqual({ alwaysOn: false, voiceChannelId: null, textChannelId: null });
  });
});

describe("joinableVoiceChannel", () => {
  // discord.js's `joinable` is false without View Channel or Connect, or while the bot is timed out.
  const client = {
    channels: {
      cache: new Collection<string, unknown>([
        [VOICE, { isVoiceBased: () => true, joinable: true }],
        [GONE, { isVoiceBased: () => true, joinable: false }],
        [TEXT, { isVoiceBased: () => false, joinable: true }],
      ]),
    },
  } as unknown as Client;

  test("a cached voice channel the bot may join is joinable", () => {
    expect(joinableVoiceChannel(client, VOICE)).toBe(true);
  });

  test("a voice channel the bot lacks the permission to join is not", () => {
    expect(joinableVoiceChannel(client, GONE)).toBe(false);
  });

  test("a channel that is not a voice channel is not", () => {
    expect(joinableVoiceChannel(client, TEXT)).toBe(false);
  });

  test("a channel missing from the cache is not", () => {
    expect(joinableVoiceChannel(client, OTHER)).toBe(false);
  });
});

describe("rejoinAfterErrorDestroy", () => {
  const JOIN = { op: 4, d: { guild_id: GUILD, channel_id: VOICE, self_mute: false, self_deaf: true } };

  // An idle player in VOICE; voice is the bot's voice state as Discord last reported it.
  async function idlePlayer({ alwaysOn = true } = {}) {
    const started = await start();
    started.ctx.settings.setAlwaysOn(GUILD, alwaysOn, { voiceChannelId: VOICE, textChannelId: TEXT });
    const voice = { channelId: VOICE as string | null };
    const client = { guilds: { cache: new Collection([[GUILD, { members: { me: { voice } } }]]) } };
    rejoinAfterErrorDestroy({ ...started.ctx, client });
    const player = await joinIdle(started.ctx, { guildId: GUILD, voiceChannelId: VOICE, textChannelId: TEXT });
    return { ...started, voice, player };
  }

  // lavalink-client destroys the player on the fourth track error within its 35 s window.
  async function errorDestroy(): Promise<void> {
    const destroyed = new Promise((resolve) => harness?.manager.once("playerDestroy", resolve));
    const exception = { message: "This video is unavailable", severity: "common", cause: "blocked" };
    for (let i = 0; i < 4; i++) harness?.fake.sendEvent({ op: "event", type: "TrackExceptionEvent", guildId: GUILD, track: fakeTrack("Broken"), exception });
    await destroyed;
  }

  // Stuck tracks share that counter and destroy with their own reason.
  async function stuckDestroy(): Promise<void> {
    const destroyed = new Promise((resolve) => harness?.manager.once("playerDestroy", resolve));
    for (let i = 0; i < 4; i++) harness?.fake.sendEvent({ op: "event", type: "TrackStuckEvent", guildId: GUILD, track: fakeTrack("Stuck"), thresholdMs: 10000 });
    await destroyed;
  }

  test("a 24/7 guild rejoins idle once Discord reports the bot left, so the leave's teardown cannot undo it", async () => {
    const { ctx, gateway, manager, voice } = await idlePlayer();
    await errorDestroy();
    expect(manager.getPlayer(GUILD)).toBeUndefined();

    voice.channelId = null;
    rejoinIfPending(ctx, GUILD);
    await waitUntil(() => manager.getPlayer(GUILD) !== undefined);
    expect(manager.getPlayer(GUILD)).toMatchObject({ voiceChannelId: VOICE, textChannelId: TEXT, volume: 80 });
    expect(manager.getPlayer(GUILD)?.queue.current).toBeNull();
    expect(gateway.at(-1)).toEqual(JOIN);
  });

  test("rejoins right away when Discord already reported the leave", async () => {
    const { manager, voice } = await idlePlayer();
    voice.channelId = null;
    await errorDestroy();
    await waitUntil(() => manager.getPlayer(GUILD) !== undefined);
    expect(manager.getPlayer(GUILD)).toMatchObject({ voiceChannelId: VOICE, textChannelId: TEXT });
  });

  test("a 24/7 guild also rejoins after too many stuck tracks", async () => {
    const { manager, voice } = await idlePlayer();
    voice.channelId = null;
    await stuckDestroy();
    await waitUntil(() => manager.getPlayer(GUILD) !== undefined);
    expect(manager.getPlayer(GUILD)).toMatchObject({ voiceChannelId: VOICE, textChannelId: TEXT });
  });

  test("a deliberate destroy does not rejoin", async () => {
    const { ctx, manager, voice, player } = await idlePlayer();
    await player.destroy();
    voice.channelId = null;
    rejoinIfPending(ctx, GUILD);
    await Bun.sleep(20);
    expect(manager.getPlayer(GUILD)).toBeUndefined();
  });

  test("a guild without 24/7 does not rejoin", async () => {
    const { ctx, manager, voice } = await idlePlayer({ alwaysOn: false });
    await errorDestroy();
    voice.channelId = null;
    rejoinIfPending(ctx, GUILD);
    await Bun.sleep(20);
    expect(manager.getPlayer(GUILD)).toBeUndefined();
  });
});
