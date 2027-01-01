import { afterEach, describe, expect, jest, spyOn, test } from "bun:test";
import type { SearchPlatform } from "lavalink-client";
import { play } from "../commands/play.ts";
import { radio } from "../commands/radio.ts";
import { search } from "../commands/search.ts";
import { handleSearchComponent } from "../interactions/search.ts";
import { fakeTrack } from "../testing/fakeLavalink.ts";
import { GUILD, type LavalinkHarness, lastContent, recordingInteraction, startLavalinkHarness, testContext } from "../testing/lavalinkHarness.ts";
import { inTurn, searchTracks, withLavalinkErrors } from "./guildPlayer.ts";
import { searchSessions } from "./searchSessions.ts";

let harness: LavalinkHarness | undefined;

afterEach(async () => {
  jest.restoreAllMocks();
  await harness?.close();
  harness = undefined;
});

async function setup() {
  harness = await startLavalinkHarness(["Song A", "Song B"].map((title) => fakeTrack(title)));
  return { h: harness, ctx: testContext(harness.manager), joins: spyOn(harness.manager.options, "sendToShard") };
}

function slash(query: string) {
  return Object.assign(recordingInteraction(), {
    guildId: GUILD,
    channelId: "t1",
    user: { id: "u1" },
    member: { voice: { channelId: "v1" } },
    options: { getString: () => query, getBoolean: () => null },
  });
}

// Holds the searches for this text until released.
function holdSearch(h: LavalinkHarness, text: string) {
  const started = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  h.fake.onLoad = async (identifier) => {
    if (identifier.endsWith(`:${text}`)) {
      started.resolve();
      await released.promise;
    }
    return undefined;
  };
  return { started: started.promise, release: () => released.resolve() };
}

const titles = (h: LavalinkHarness) => {
  const player = h.manager.getPlayer(GUILD);
  return [player?.queue.current, ...(player?.queue.tracks ?? [])].map((track) => track?.info.title);
};

// A player that is being destroyed and has not left yet.
function startLeaving(h: LavalinkHarness) {
  const player = h.manager.createPlayer({ guildId: GUILD, voiceChannelId: "v1" });
  const left = Promise.withResolvers<void>();
  const disconnect = player.disconnect.bind(player);
  player.disconnect = async (force) => {
    await left.promise;
    return disconnect(force);
  };
  return { player, stopped: player.destroy(), leave: () => left.resolve() };
}

describe("requests for songs", () => {
  test.each([
    ["/play", play],
    ["/radio", radio],
  ])("%s still plays the song when the player is stopped during the search", async (_name, command) => {
    const { h, ctx } = await setup();
    const existing = h.manager.createPlayer({ guildId: GUILD, voiceChannelId: "v1" });
    const held = holdSearch(h, "Song A");
    const request = command(slash("Song A"), ctx);
    await held.started;
    await existing.destroy();
    held.release();
    await request;
    expect(h.manager.getPlayer(GUILD)).not.toBe(existing);
    expect(titles(h)[0]).toBe("Song A");
  });

  test("waits for a player that is still leaving, and plays in a new one", async () => {
    const { h, ctx } = await setup();
    const leaving = startLeaving(h);
    const held = holdSearch(h, "Song A");
    const request = play(slash("Song A"), ctx);
    leaving.leave();
    await held.started;
    held.release();
    await Promise.all([leaving.stopped, request]);
    expect(h.manager.getPlayer(GUILD)).not.toBe(leaving.player);
    expect(titles(h)).toEqual(["Song A"]);
  });

});

describe("requests for songs", () => {
  test("two at once both end up in the queue, in the order asked", async () => {
    const { h, ctx } = await setup();
    const held = holdSearch(h, "Song A");
    const first = play(slash("Song A"), ctx);
    await held.started;
    const second = play(slash("Song B"), ctx);
    // Round trips in which the second request gets ahead, unless it waits for the first.
    for (let i = 0; i < 10; i++) await h.manager.nodeManager.leastUsedNodes()[0]?.search({ query: "other" }, { id: "u1" });
    held.release();
    await Promise.all([first, second]);
    expect(titles(h)).toEqual(["Song A", "Song B"]);
  });

  test("a fourth from the same person is refused while three wait, and others still get in", async () => {
    const { h, ctx } = await setup();
    const held = holdSearch(h, "Song A");
    const waiting = [play(slash("Song A"), ctx), play(slash("Song B"), ctx), play(slash("Song B"), ctx)];
    await held.started;
    const fourth = slash("Song B");
    await withLavalinkErrors(fourth, ctx, "play", () => play(fourth, ctx));
    expect(lastContent(fourth.responses)).toBe(ctx.t("TOO_MANY_REQUESTS"));
    const other = play(Object.assign(slash("Song B"), { user: { id: "u2" } }), ctx);
    held.release();
    await Promise.all([...waiting, other]);
    expect(titles(h)).toHaveLength(4);
    await play(slash("Song A"), ctx);
    expect(titles(h)).toHaveLength(5);
  });

  test("one that finds nothing does not take the player from the next", async () => {
    const { h, ctx } = await setup();
    await Promise.all([search(slash("nothing"), ctx), play(slash("Song B"), ctx)]);
    expect(titles(h)).toEqual(["Song B"]);
  });

  test.each([
    ["/play", play],
    ["/radio", radio],
    ["/search", search],
  ])("%s with no result leaves no player and does not join voice", async (_name, command) => {
    const { h, ctx, joins } = await setup();
    await command(slash("nothing"), ctx);
    expect(h.manager.getPlayer(GUILD)).toBeUndefined();
    // Dropping a player sends a leave; a join names a channel.
    expect(joins.mock.calls.filter(([, payload]) => (payload as { d: { channel_id: string | null } }).d.channel_id !== null)).toEqual([]);
  });

  test("a track picked from /search waits for a player that is leaving", async () => {
    const { h, ctx } = await setup();
    const track = (await h.manager.nodeManager.leastUsedNodes()[0]?.search({ query: "Song A" }, { id: "u1" }))?.tracks[0];
    if (!track) throw new Error("no track");
    const session = searchSessions.create({ userId: "u1", guildId: GUILD, query: "Song A", tracks: [track], voiceChannelId: "v1", textChannelId: "t1" });
    const leaving = startLeaving(h);
    const interaction = Object.assign(recordingInteraction(), { customId: `search:select:${session.id}`, user: { id: "u1" }, member: { voice: { channelId: "v1" } }, values: ["0"] });
    const picked = handleSearchComponent(interaction, ctx);
    leaving.leave();
    await Promise.all([leaving.stopped, picked]);
    expect(titles(h)).toEqual(["Song A"]);
    expect(lastContent(interaction.responses)).toBe(ctx.t("SEARCH_TRACK_ADDED", "Song A"));
  });
});

test("a failed turn does not block the next one of the server", async () => {
  const failed = inTurn(GUILD, () => Promise.reject(new Error("boom")));
  const next = inTurn(GUILD, () => Promise.resolve("ran"));
  await expect(failed).rejects.toThrow("boom");
  expect(await next).toBe("ran");
});

describe("searching somewhere else", () => {
  const empty = () => Promise.resolve({ loadType: "empty", data: {} });

  // The fake answers only for the sources named; the rest find nothing or fail.
  async function search(query: string, options: { found?: string[]; failing?: string[]; platform?: SearchPlatform } = {}) {
    const { found = [], failing = [], platform = "ytsearch" } = options;
    const { h } = await setup();
    h.manager.options.playerOptions = { ...h.manager.options.playerOptions, defaultSearchPlatform: platform };
    const asked: string[] = [];
    h.fake.onLoad = (identifier) => {
      asked.push(identifier);
      const source = identifier.split(":")[0] ?? "";
      if (failing.includes(source)) return Promise.resolve({ loadType: "error", data: { message: "blocked", severity: "common" } });
      return found.includes(source) ? Promise.resolve(undefined) : empty();
    };
    const node = h.manager.nodeManager.leastUsedNodes()[0];
    if (!node) throw new Error("no node");
    const result = await searchTracks({ LavalinkManager: h.manager, search: node.search.bind(node) }, query, { id: "u1" });
    return { asked, titles: result.tracks.map((track) => track.info.title) };
  }

  test("a name with no result goes to YouTube Music, then SoundCloud", async () => {
    expect(await search("Song A", { found: ["scsearch"] })).toEqual({ asked: ["ytsearch:Song A", "ytmsearch:Song A", "scsearch:Song A"], titles: ["Song A"] });
  });

  test("stops at the first platform that has it, and skips the default one", async () => {
    expect((await search("Song A", { platform: "ytmsearch", found: ["scsearch"] })).asked).toEqual(["ytmsearch:Song A", "scsearch:Song A"]);
  });

  test("a failing platform reads as no result", async () => {
    expect(await search("Song A", { failing: ["ytmsearch", "scsearch"] })).toMatchObject({ titles: [] });
  });

  test.each(["ytsearch:Song A", "soundcloud:Song A", "youtube music:Song A", "https://example.com/a"])("%p is asked for once", async (query) => {
    expect((await search(query)).asked).toHaveLength(1);
  });
});
