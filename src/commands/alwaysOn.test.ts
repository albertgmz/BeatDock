import { afterEach, describe, expect, jest, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { ApplicationCommandOptionType, Collection, InteractionContextType, PermissionFlagsBits } from "discord.js";
import { openDatabase } from "../db.ts";
import { clearEmptyChannelTimer, hasEmptyChannelTimer, startEmptyChannelTimer } from "../events/voiceStateUpdate.ts";
import { openGuildSettings } from "../settings/store.ts";
import { fakeTrack } from "../testing/fakeLavalink.ts";
import { GUILD, type LavalinkHarness, recordingInteraction, startLavalinkHarness, testContext } from "../testing/lavalinkHarness.ts";
import { alwaysOnCommand, setAlwaysOnMode } from "./alwaysOn.ts";

const VOICE = "222222222222222222";
const TEXT = "333333333333333333";
const BOT_VOICE = "555555555555555555";
const BOT_TEXT = "666666666666666666";
const IDLE_MS = 30_000;
const EMPTY_MS = 10_000;
const AUTOPLAY_GRACE_MS = 5000;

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
  harness = await startLavalinkHarness([fakeTrack("Song A")]);
  db = openDatabase(":memory:");
  const gateway: unknown[] = [];
  harness.manager.options.sendToShard = (_guildId, payload) => void gateway.push(payload);
  const base = testContext(harness.manager);
  const ctx = {
    ...base,
    config: { defaultVolume: 80, queueEmptyDestroyMs: IDLE_MS, emptyChannelDestroyMs: EMPTY_MS },
    settings: openGuildSettings(db),
    client: { user: null },
    playerMessages: { has: () => false, sendToPlayerChannel: () => Promise.resolve(), delete: () => Promise.resolve() },
  };
  return { ctx, gateway, manager: harness.manager };
}

interface RequestOptions {
  admin?: boolean;
  enabled?: boolean;
  // The member's voice channel.
  voiceChannelId?: string | null;
  // Humans with the bot in its voice channel; undefined when the bot is not in voice.
  humans?: number;
}

function request({ admin = true, enabled = true, voiceChannelId = VOICE, humans }: RequestOptions = {}) {
  const members = new Collection<string, { user: { bot: boolean } }>([["bot", { user: { bot: true } }]]);
  for (let i = 0; i < (humans ?? 0); i++) members.set(`human${i}`, { user: { bot: false } });
  const channel = humans === undefined ? null : { id: BOT_VOICE, members };
  return Object.assign(recordingInteraction(), {
    guildId: GUILD,
    channelId: TEXT,
    memberPermissions: { has: (permission: bigint) => admin && permission === PermissionFlagsBits.Administrator },
    member: { voice: { channelId: voiceChannelId } },
    options: { getBoolean: () => enabled },
    guild: { members: { me: { voice: { channel } } } },
  });
}

// A destroy started by a timer finishes over real I/O.
async function settle(): Promise<void> {
  jest.useRealTimers();
  await Bun.sleep(50);
}

describe("alwaysOnCommand", () => {
  test("is a guild-only /247 with a required enabled option, hidden from non-administrators by default", () => {
    expect(alwaysOnCommand.data.toJSON()).toMatchObject({
      name: "247",
      contexts: [InteractionContextType.Guild],
      default_member_permissions: String(PermissionFlagsBits.Administrator),
      options: [{ name: "enabled", type: ApplicationCommandOptionType.Boolean, required: true }],
    });
  });
});

async function idleAlwaysOn() {
  const started = await start();
  await setAlwaysOnMode(request(), started.ctx);
  const player = started.manager.getPlayer(GUILD);
  if (!player) throw new Error("no player");
  return { ...started, player };
}

// Returns whether the grace has fired.
function scheduleGrace(lifecycle: Pick<Awaited<ReturnType<typeof start>>["ctx"]["lifecycle"], "scheduleQueueEnd">): () => boolean {
  let fired = false;
  lifecycle.scheduleQueueEnd(GUILD, AUTOPLAY_GRACE_MS, () => (fired = true));
  return () => fired;
}

const isDelete = (request: { method: string }): boolean => request.method === "DELETE";

describe("setAlwaysOnMode", () => {
  test("refuses a non-administrator and changes nothing", async () => {
    const { ctx, manager } = await start();
    const interaction = request({ admin: false });
    await setAlwaysOnMode(interaction, ctx);

    expect(interaction.responses).toEqual([{ method: "reply", options: { content: ctx.t("STATUS_ADMIN_ONLY"), flags: 64 } }]);
    expect(ctx.settings.get(GUILD).alwaysOn).toBe(false);
    expect(manager.getPlayer(GUILD)).toBeUndefined();
  });

  test("without a player, joins the caller's voice channel and stays there idle", async () => {
    const { ctx, gateway, manager } = await start();
    const interaction = request();
    await setAlwaysOnMode(interaction, ctx);

    expect(interaction.responses).toEqual([{ method: "reply", options: { content: ctx.t("ALWAYS_ON_ENABLED"), flags: 64 } }]);
    expect(ctx.settings.get(GUILD)).toEqual({ alwaysOn: true, voiceChannelId: VOICE, textChannelId: TEXT });
    const player = manager.getPlayer(GUILD);
    expect(player).toMatchObject({ voiceChannelId: VOICE, textChannelId: TEXT, volume: 80 });
    expect(player?.queue.current).toBeNull();
    expect(gateway).toEqual([{ op: 4, d: { guild_id: GUILD, channel_id: VOICE, self_mute: false, self_deaf: true } }]);
  });

  test("without a player or a caller in voice, stores the setting for the next time the bot joins", async () => {
    const { ctx, gateway, manager } = await start();
    const interaction = request({ voiceChannelId: null });
    await setAlwaysOnMode(interaction, ctx);

    expect(interaction.responses).toEqual([{ method: "reply", options: { content: ctx.t("ALWAYS_ON_ENABLED_LATER"), flags: 64 } }]);
    expect(ctx.settings.get(GUILD)).toEqual({ alwaysOn: true, voiceChannelId: null, textChannelId: null });
    expect(manager.getPlayer(GUILD)).toBeUndefined();
    expect(gateway).toEqual([]);
  });

  test("with a player, keeps its channels and cancels the pending leave timers", async () => {
    const { ctx, manager } = await start();
    const player = manager.createPlayer({ guildId: GUILD, voiceChannelId: BOT_VOICE, textChannelId: BOT_TEXT });
    await player.connect();
    jest.useFakeTimers();
    let leaveFired = false;
    ctx.lifecycle.scheduleIdleDestroy(GUILD, IDLE_MS, () => (leaveFired = true));
    startEmptyChannelTimer(ctx, GUILD);
    expect(hasEmptyChannelTimer(GUILD)).toBe(true);

    const interaction = request({ humans: 0 });
    await setAlwaysOnMode(interaction, ctx);
    expect(ctx.lifecycle.hasIdleDestroy(GUILD)).toBe(false);
    expect(hasEmptyChannelTimer(GUILD)).toBe(false);
    jest.advanceTimersByTime(IDLE_MS * 2);
    await settle();

    expect(interaction.responses).toEqual([{ method: "reply", options: { content: ctx.t("ALWAYS_ON_ENABLED"), flags: 64 } }]);
    expect(ctx.settings.get(GUILD)).toEqual({ alwaysOn: true, voiceChannelId: BOT_VOICE, textChannelId: BOT_TEXT });
    expect(leaveFired).toBe(false);
    expect(manager.getPlayer(GUILD)).toBe(player);
  });
});

describe("setAlwaysOnMode", () => {
  // The grace is what finishes an ended queue (its notice, the player message, the guild state).
  test("with a player, lets a pending autoplay grace finish the ended queue", async () => {
    const { ctx, manager } = await start();
    const player = manager.createPlayer({ guildId: GUILD, voiceChannelId: BOT_VOICE, textChannelId: BOT_TEXT });
    await player.connect();
    jest.useFakeTimers();
    let graceFired = false;
    ctx.lifecycle.scheduleQueueEnd(GUILD, AUTOPLAY_GRACE_MS, () => (graceFired = true));

    await setAlwaysOnMode(request({ humans: 1 }), ctx);
    jest.advanceTimersByTime(AUTOPLAY_GRACE_MS);

    expect(graceFired).toBe(true);
  });
});

describe("setAlwaysOnMode", () => {
  describe("turning it off", () => {
    test("clears the setting and leaves QUEUE_EMPTY_DESTROY_MS later when nothing plays", async () => {
      const { ctx, manager, player } = await idleAlwaysOn();
      jest.useFakeTimers();
      const interaction = request({ enabled: false, humans: 1 });
      await setAlwaysOnMode(interaction, ctx);

      expect(interaction.responses).toEqual([{ method: "reply", options: { content: ctx.t("ALWAYS_ON_DISABLED"), flags: 64 } }]);
      expect(ctx.settings.get(GUILD)).toEqual({ alwaysOn: false, voiceChannelId: null, textChannelId: null });
      jest.advanceTimersByTime(IDLE_MS - 1);
      expect(manager.getPlayer(GUILD)).toBe(player);
      jest.advanceTimersByTime(1);
      await settle();
      expect(manager.getPlayer(GUILD)).toBeUndefined();
    });

    test("during an autoplay grace, leaves the grace running and schedules no leave of its own", async () => {
      const { ctx, manager, player } = await idleAlwaysOn();
      jest.useFakeTimers();
      const graceFired = scheduleGrace(ctx.lifecycle);
      await setAlwaysOnMode(request({ enabled: false, humans: 1 }), ctx);

      expect(ctx.lifecycle.hasIdleDestroy(GUILD)).toBe(false);
      jest.advanceTimersByTime(AUTOPLAY_GRACE_MS);
      expect(graceFired()).toBe(true);
      expect(manager.getPlayer(GUILD)).toBe(player);
    });

    test("while a track plays, keeps playing past QUEUE_EMPTY_DESTROY_MS", async () => {
      const { ctx, manager, player } = await idleAlwaysOn();
      const [track] = (await player.search({ query: "Song A" }, { id: "u1" })).tracks;
      if (!track) throw new Error("no track");
      await player.queue.add(track);
      const started = new Promise((resolve) => manager.once("trackStart", resolve));
      await player.play();
      await started;
      jest.useFakeTimers();
      await setAlwaysOnMode(request({ enabled: false, humans: 1 }), ctx);

      jest.advanceTimersByTime(IDLE_MS * 2);
      await settle();
      expect(manager.getPlayer(GUILD)).toBe(player);
      expect(player.queue.current?.info.title).toBe("Song A");
      expect(harness?.fake.requests.some(isDelete)).toBe(false);
    });

    test("leaves EMPTY_CHANNEL_DESTROY_MS later when no human is in the bot's channel", async () => {
      const { ctx, manager, player } = await idleAlwaysOn();
      jest.useFakeTimers();
      await setAlwaysOnMode(request({ enabled: false, humans: 0 }), ctx);

      jest.advanceTimersByTime(EMPTY_MS - 1);
      expect(manager.getPlayer(GUILD)).toBe(player);
      jest.advanceTimersByTime(1);
      await settle();
      expect(manager.getPlayer(GUILD)).toBeUndefined();
    });
  });
});
