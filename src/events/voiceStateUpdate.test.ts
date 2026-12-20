import { afterEach, describe, expect, jest, test } from "bun:test";
import type { Database } from "bun:sqlite";
import type { Client, VoiceState } from "discord.js";
import { rejoinAfterErrorDestroy } from "../discord/alwaysOn.ts";
import type { BotContext } from "../discord/context.ts";
import { openDatabase } from "../db.ts";
import { openGuildSettings } from "../settings/store.ts";
import { fakeTrack } from "../testing/fakeLavalink.ts";
import { waitUntil } from "../testing/playerHarness.ts";
import { GUILD, type LavalinkHarness, startLavalinkHarness, testContext } from "../testing/lavalinkHarness.ts";
import { clearEmptyChannelTimer, hasEmptyChannelTimer, startEmptyChannelTimer, voiceAction, voiceStateUpdate } from "./voiceStateUpdate.ts";

const BOT = "bot";
const bot = (channelId: string | null, humans = 0) => ({ id: BOT, channelId, humans });

describe("voiceAction", () => {
  test("the bot leaving voice tears the guild down", () => {
    expect(voiceAction({ userId: BOT, oldChannelId: "a", newChannelId: null }, bot(null))).toBe("teardown");
  });

  test("the bot joining or being moved is left to lavalink-client", () => {
    expect(voiceAction({ userId: BOT, oldChannelId: null, newChannelId: "a" }, bot("a"))).toBe("none");
    expect(voiceAction({ userId: BOT, oldChannelId: "a", newChannelId: "b" }, bot("b"))).toBe("none");
  });

  test("the last human leaving the bot's channel starts the empty-channel timer", () => {
    expect(voiceAction({ userId: "u", oldChannelId: "a", newChannelId: null }, bot("a", 0))).toBe("startEmptyTimer");
    expect(voiceAction({ userId: "u", oldChannelId: "a", newChannelId: "b" }, bot("a", 0))).toBe("startEmptyTimer");
  });

  test("a human (re)joining the bot's channel cancels it", () => {
    expect(voiceAction({ userId: "u", oldChannelId: null, newChannelId: "a" }, bot("a", 1))).toBe("cancelEmptyTimer");
  });

  test("other channels and a bot outside voice are ignored", () => {
    expect(voiceAction({ userId: "u", oldChannelId: "x", newChannelId: "y" }, bot("a", 0))).toBe("none");
    expect(voiceAction({ userId: "u", oldChannelId: "a", newChannelId: null }, bot(null))).toBe("none");
  });
});

describe("startEmptyChannelTimer", () => {
  const EMPTY_MS = 60_000;
  let harness: LavalinkHarness | undefined;
  let db: Database | undefined;

  afterEach(async () => {
    jest.useRealTimers();
    clearEmptyChannelTimer(GUILD);
    await harness?.close();
    harness = undefined;
    db?.close();
    db = undefined;
  });

  async function start() {
    harness = await startLavalinkHarness([]);
    db = openDatabase(":memory:");
    const base = testContext(harness.manager);
    const ctx = {
      ...base,
      config: { ...base.config, emptyChannelDestroyMs: EMPTY_MS },
      settings: openGuildSettings(db),
      client: { user: null },
      playerMessages: { has: () => false, sendToPlayerChannel: () => Promise.resolve(), delete: () => Promise.resolve() },
    };
    const player = harness.manager.createPlayer({ guildId: GUILD, voiceChannelId: "222222222222222222", textChannelId: "333333333333333333" });
    jest.useFakeTimers();
    return { ctx, player };
  }

  // A destroy started by a timer finishes over real I/O.
  async function settle(): Promise<void> {
    jest.useRealTimers();
    await Bun.sleep(50);
  }

  test("without 24/7 the bot leaves when it fires", async () => {
    const { ctx } = await start();
    startEmptyChannelTimer(ctx, GUILD);
    jest.advanceTimersByTime(EMPTY_MS - 1);
    expect(ctx.lavalink.manager.getPlayer(GUILD)).toBeDefined();
    jest.advanceTimersByTime(1);
    await settle();
    expect(ctx.lavalink.manager.getPlayer(GUILD)).toBeUndefined();
  });

  test("with 24/7 on it does not start", async () => {
    const { ctx, player } = await start();
    ctx.settings.setAlwaysOn(GUILD, true);
    startEmptyChannelTimer(ctx, GUILD);
    expect(hasEmptyChannelTimer(GUILD)).toBe(false);
    jest.advanceTimersByTime(EMPTY_MS * 2);
    await settle();
    expect(ctx.lavalink.manager.getPlayer(GUILD)).toBe(player);
  });

  test("one already running does nothing if 24/7 was turned on meanwhile", async () => {
    const { ctx, player } = await start();
    startEmptyChannelTimer(ctx, GUILD);
    ctx.settings.setAlwaysOn(GUILD, true);
    jest.advanceTimersByTime(EMPTY_MS * 2);
    await settle();
    expect(ctx.lavalink.manager.getPlayer(GUILD)).toBe(player);
  });
});

const BOT_ID = "123456789012345678";
const VOICE = "222222222222222222";
const MOVED = "555555555555555555";
const TEXT = "333333333333333333";
let harness: LavalinkHarness | undefined;
let db: Database | undefined;

// Registers the hook in the describe that calls it.
function closeAfterEach(): void {
  afterEach(async () => {
    await harness?.close();
    harness = undefined;
    db?.close();
    db = undefined;
  });
}

// The registered listener, driven with the bot's own voice state changes; discord.js runs it on its own.
async function start() {
  harness = await startLavalinkHarness([]);
  db = openDatabase(":memory:");
  const ctx = {
    ...testContext(harness.manager),
    client: { user: { id: BOT_ID, setActivity: () => undefined } },
    settings: openGuildSettings(db),
    playerMessages: { delete: () => Promise.resolve() },
  };
  let listener: ((oldState: VoiceState, newState: VoiceState) => void) | undefined;
  const client = { on: (_name: string, fn: typeof listener) => (listener = fn) } as unknown as Client;
  voiceStateUpdate.register(client, ctx as unknown as BotContext);
  const botMoves = async (from: string | null, to: string | null): Promise<void> => {
    const guild = { id: GUILD, members: { me: { voice: { channel: null } } } };
    listener?.({ id: BOT_ID, channelId: from, guild } as unknown as VoiceState, { id: BOT_ID, channelId: to, guild } as unknown as VoiceState);
    await Bun.sleep(0);
  };
  harness.manager.createPlayer({ guildId: GUILD, voiceChannelId: VOICE, textChannelId: TEXT });
  return { ctx, botMoves };
}

describe("voiceStateUpdate", () => {
  closeAfterEach();

  test("the bot's leave after lavalink-client destroyed a 24/7 guild's player over track errors rejoins its channel", async () => {
    const { ctx, botMoves } = await start();
    ctx.settings.setAlwaysOn(GUILD, true, { voiceChannelId: VOICE, textChannelId: TEXT });
    const voice = { channelId: VOICE as string | null };
    rejoinAfterErrorDestroy({ ...ctx, client: { guilds: { cache: new Map([[GUILD, { members: { me: { voice } } }]]) } } });
    const destroyed = new Promise((resolve) => harness?.manager.once("playerDestroy", resolve));
    const exception = { message: "This video is unavailable", severity: "common", cause: "blocked" };
    for (let i = 0; i < 4; i++) harness?.fake.sendEvent({ op: "event", type: "TrackExceptionEvent", guildId: GUILD, track: fakeTrack("Broken"), exception });
    await destroyed;

    voice.channelId = null;
    await botMoves(VOICE, null);
    await waitUntil(() => harness?.manager.getPlayer(GUILD) !== undefined);
    expect(harness?.manager.getPlayer(GUILD)).toMatchObject({ voiceChannelId: VOICE, textChannelId: TEXT });
  });

  test("in a 24/7 guild, the bot joining and then being moved stores each channel for the next restart", async () => {
    const { ctx, botMoves } = await start();
    ctx.settings.setAlwaysOn(GUILD, true);

    await botMoves(null, VOICE);
    expect(ctx.settings.get(GUILD)).toEqual({ alwaysOn: true, voiceChannelId: VOICE, textChannelId: TEXT });
    await botMoves(VOICE, MOVED);
    expect(ctx.settings.get(GUILD)).toEqual({ alwaysOn: true, voiceChannelId: MOVED, textChannelId: TEXT });
  });

  test("in any other guild, it stores nothing", async () => {
    const { ctx, botMoves } = await start();

    await botMoves(null, VOICE);
    await botMoves(VOICE, MOVED);
    expect(ctx.settings.get(GUILD)).toEqual({ alwaysOn: false, voiceChannelId: null, textChannelId: null });
  });
});
