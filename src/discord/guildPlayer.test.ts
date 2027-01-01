import { afterEach, describe, expect, jest, spyOn, test } from "bun:test";
import { play } from "../commands/play.ts";
import { radio } from "../commands/radio.ts";
import { search } from "../commands/search.ts";
import { handleSearchComponent } from "../interactions/search.ts";
import { fakeTrack } from "../testing/fakeLavalink.ts";
import { GUILD, type LavalinkHarness, lastContent, recordingInteraction, startLavalinkHarness, testContext } from "../testing/lavalinkHarness.ts";
import { inTurn } from "./guildPlayer.ts";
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
