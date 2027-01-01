import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { type ButtonBuilder, type EmbedBuilder, MessageFlags, type StringSelectMenuBuilder } from "discord.js";
import { LavalinkManager, type LavalinkNode, type Player } from "lavalink-client";
import { forgetIcons, loadIcons } from "../discord/icons.ts";
import { translator } from "../discord/text.ts";
import { logger } from "../logger.ts";
import { PlayerLifecycle } from "../player/lifecycle.ts";
import { PlayerState } from "../player/state.ts";
import { type FakeLavalink, startFakeLavalink } from "../testing/fakeLavalink.ts";
import { buildFilterResponse, type FilterInteraction, type FilterResponse, runFilterAction } from "./filter.ts";

const t = translator("en");
const GUILD = "111111111111111111";

interface PlayerStub {
  filterManager: { filters: { nightcore: boolean; vaporwave: boolean; rotation: boolean; karaoke: boolean; tremolo: boolean; vibrato: boolean; lowPass: boolean } };
  getData<T>(key: string): T;
}

function playerStub(active: Partial<PlayerStub["filterManager"]["filters"]> = {}, eqPreset?: string): PlayerStub {
  const filters = { nightcore: false, vaporwave: false, rotation: false, karaoke: false, tremolo: false, vibrato: false, lowPass: false, ...active };
  const data = new Map<string, unknown>([["activeEqPreset", eqPreset]]);
  return { filterManager: { filters }, getData: <T>(key: string) => data.get(key) as T };
}

function parts(response: FilterResponse) {
  const [selectRow, navRow] = response.components;
  const embed = response.embeds[0] as EmbedBuilder;
  const select = selectRow?.components[0] as StringSelectMenuBuilder;
  const nav = (navRow?.components ?? []) as ButtonBuilder[];
  return {
    embed: embed.toJSON(),
    select: select.toJSON(),
    options: select.options.map((option) => option.toJSON()),
    navIds: nav.map((button) => ("custom_id" in button.data ? button.data.custom_id : undefined)),
  };
}

describe("buildFilterResponse", () => {
  test("page 1 lists the effects and only links forward", () => {
    const { embed, select, options, navIds } = parts(buildFilterResponse(playerStub(), 1, t));
    expect(select.custom_id).toBe("filter:select");
    expect(select.placeholder).toBe("Select a filter to apply or remove.");
    expect(options.map((o) => o.value)).toEqual(["bassboost", "nightcore", "vaporwave", "8d", "karaoke", "tremolo", "vibrato", "lowpass", "reset"]);
    expect(options[0]).toMatchObject({ label: "Bass Boost", description: "Boosted low frequencies" });
    expect(navIds).toEqual(["filter:next:2"]);
    expect(embed.title).toBe("🎛️ Audio Filters");
    expect(embed.description).toBe("No filters active.\n\nSelect a filter to apply or remove.");
    expect(embed.footer?.text).toBe("Page 1/2");
  });

  test("page 2 lists the EQ presets and only links back", () => {
    const { options, navIds, embed } = parts(buildFilterResponse(playerStub(), 2, t));
    expect(options.map((o) => o.value)).toEqual([
      "bassboost_low",
      "bassboost_high",
      "rock",
      "pop",
      "electronic",
      "gaming",
      "classic",
      "fullsound",
      "bettermusic",
    ]);
    expect(navIds).toEqual(["filter:prev:1"]);
    expect(embed.footer?.text).toBe("Page 2/2");
  });

  test("the page buttons show the bot's own icons", async () => {
    await loadIcons({ fetch: () => Promise.resolve(new Map()), create: ({ name }) => Promise.resolve({ id: `id-${name}`, name }) });
    const buttons = [1, 2].map((page) => (buildFilterResponse(playerStub(), page, t).components[1]?.components[0] as ButtonBuilder).toJSON());
    forgetIcons();
    expect(buttons[0]).toMatchObject({ emoji: { name: "beatdock2_next" } });
    expect(buttons[1]).toMatchObject({ emoji: { name: "beatdock2_previous" } });
  });

  test("active filters are listed and ticked", () => {
    const { embed, options } = parts(buildFilterResponse(playerStub({ nightcore: true, rotation: true }, "bassboost"), 1, t));
    expect(embed.description).toBe("**Active:** Bass Boost, Nightcore, 8D Audio\n\nSelect a filter to apply or remove.");
    expect(options.filter((o) => o.label.endsWith(" ✓")).map((o) => o.value)).toEqual(["bassboost", "nightcore", "8d"]);
  });

  test("an EQ preset is only active for its own key", () => {
    const { embed, options } = parts(buildFilterResponse(playerStub({}, "rock"), 2, t));
    expect(embed.description?.startsWith("**Active:** Rock\n")).toBe(true);
    expect(options.filter((o) => o.label.endsWith(" ✓")).map((o) => o.value)).toEqual(["rock"]);
  });
});

let fake: FakeLavalink | undefined;
let manager: LavalinkManager | undefined;
const ctx = { t, state: new PlayerState(false), lifecycle: new PlayerLifecycle(() => Promise.resolve()) };

// Registers the hook in the describe that calls it.
function destroyAfterEach(): void {
  afterEach(async () => {
    ctx.lifecycle.clearAll();
    await manager?.destroyPlayer(GUILD).catch(() => undefined);
    for (const node of manager?.nodeManager.nodes.values() ?? []) node.destroy(undefined, true);
    manager = undefined;
    await fake?.stop();
    fake = undefined;
  });
}

async function startPlayer(): Promise<Player> {
  fake = await startFakeLavalink();
  const lavalink = new LavalinkManager({
    nodes: [{ host: "127.0.0.1", port: fake.port, authorization: fake.password, id: "fake", retryDelay: 50 }],
    sendToShard: () => undefined,
  });
  manager = lavalink;
  const connected = new Promise<LavalinkNode>((resolve) => lavalink.nodeManager.once("connect", resolve));
  await lavalink.init({ id: "123456789012345678", username: "BeatDockTest" });
  await connected;
  return lavalink.createPlayer({ guildId: GUILD, voiceChannelId: "v1", textChannelId: "t1" });
}

interface Recorded {
  updates: FilterResponse[];
  replies: { method: string; content: string; flags: number }[];
}

function interaction(customId: string, values?: string[]): FilterInteraction & Recorded {
  const recorded: Recorded = { updates: [], replies: [] };
  const stub: FilterInteraction & Recorded = {
    ...recorded,
    customId,
    values,
    deferred: false,
    replied: false,
    update: (response) => {
      recorded.updates.push(response);
      stub.deferred = true;
      return Promise.resolve();
    },
    reply: (options) => {
      recorded.replies.push({ method: "reply", ...options });
      stub.replied = true;
      return Promise.resolve();
    },
    followUp: (options) => {
      recorded.replies.push({ method: "followUp", ...options });
      return Promise.resolve();
    },
  };
  return stub;
}

const lastFilters = () => fake?.players.get(GUILD)?.filters ?? {};

describe("runFilterAction", () => {
  destroyAfterEach();

  test("toggling an effect applies it, then removes it", async () => {
    const player = await startPlayer();
    const first = interaction("filter:select", ["nightcore"]);
    await runFilterAction(first, player, ctx);
    expect(player.filterManager.filters.nightcore).toBe(true);
    expect(lastFilters()).toHaveProperty("timescale");
    expect(first.replies).toEqual([{ method: "followUp", content: "✅ Applied: **Nightcore**", flags: MessageFlags.Ephemeral }]);
    expect(first.updates).toHaveLength(1);
    expect(parts(first.updates[0] as FilterResponse).navIds).toEqual(["filter:next:2"]);

    const second = interaction("filter:select", ["nightcore"]);
    await runFilterAction(second, player, ctx);
    expect(player.filterManager.filters.nightcore).toBe(false);
    expect(second.replies[0]?.content).toBe("❌ Removed: **Nightcore**");
  });

  test("EQ presets replace each other and clear when picked again; the response stays on page 2", async () => {
    const player = await startPlayer();
    const rock = interaction("filter:select", ["rock"]);
    await runFilterAction(rock, player, ctx);
    expect(rock.replies[0]?.content).toBe("✅ Applied: **Rock**");
    expect(parts(rock.updates[0] as FilterResponse).navIds).toEqual(["filter:prev:1"]);
    expect(lastFilters()).toHaveProperty("equalizer");

    const pop = interaction("filter:select", ["pop"]);
    await runFilterAction(pop, player, ctx);
    expect(pop.replies[0]?.content).toBe("✅ Applied: **Pop**");
    expect(parts(buildFilterResponse(player, 2, t)).options.filter((o) => o.label.endsWith(" ✓")).map((o) => o.value)).toEqual(["pop"]);

    const popAgain = interaction("filter:select", ["pop"]);
    await runFilterAction(popAgain, player, ctx);
    expect(popAgain.replies[0]?.content).toBe("❌ Removed: **Pop**");
    expect(player.filterManager.equalizerBands.every((band) => band.gain === 0)).toBe(true);
  });

  test("reset clears effects and the EQ preset", async () => {
    const player = await startPlayer();
    await runFilterAction(interaction("filter:select", ["karaoke"]), player, ctx);
    await runFilterAction(interaction("filter:select", ["bassboost"]), player, ctx);
    const reset = interaction("filter:select", ["reset"]);
    await runFilterAction(reset, player, ctx);
    expect(reset.replies[0]?.content).toBe("🔄 All filters have been reset.");
    expect(player.filterManager.filters.karaoke).toBe(false);
    expect(parts(reset.updates[0] as FilterResponse).embed.description).toBe("No filters active.\n\nSelect a filter to apply or remove.");
  });

  test("navigation buttons update to the page in the customId", async () => {
    const player = await startPlayer();
    const next = interaction("filter:next:2");
    await runFilterAction(next, player, ctx);
    expect(next.replies).toEqual([]);
    expect(parts(next.updates[0] as FilterResponse).navIds).toEqual(["filter:prev:1"]);

    const prev = interaction("filter:prev:1");
    await runFilterAction(prev, player, ctx);
    expect(parts(prev.updates[0] as FilterResponse).navIds).toEqual(["filter:next:2"]);
  });
});

describe("runFilterAction", () => {
  destroyAfterEach();

  test("a page that is not a number or out of range is ignored", async () => {
    const player = await startPlayer();
    for (const customId of ["filter:next:abc", "filter:next:3", "filter:prev:0", "filter:other"]) {
      const ignored = interaction(customId);
      await runFilterAction(ignored, player, ctx);
      expect(ignored.updates).toEqual([]);
      expect(ignored.replies).toEqual([]);
    }
  });

  test("a failing filter update gets an ephemeral GENERIC_ERROR reply", async () => {
    const player = await startPlayer();
    await fake?.stop();
    fake = undefined;
    const failing = interaction("filter:select", ["vibrato"]);
    const logged = spyOn(logger, "error").mockImplementation(() => undefined);
    await runFilterAction(failing, player, ctx);
    expect(logged).toHaveBeenCalledTimes(1);
    logged.mockRestore();
    expect(failing.updates).toEqual([]);
    expect(failing.replies).toEqual([{ method: "reply", content: t("GENERIC_ERROR"), flags: MessageFlags.Ephemeral }]);
  });
});
