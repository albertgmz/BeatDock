import { afterEach, expect, test } from "bun:test";
import { handleSearchComponent } from "../interactions/search.ts";
import { fakeTrack } from "../testing/fakeLavalink.ts";
import { GUILD, type LavalinkHarness, recordingInteraction, startLavalinkHarness, testContext } from "../testing/lavalinkHarness.ts";
import { searchSessions } from "./searchSessions.ts";
import { teardownGuild } from "./teardown.ts";

let harness: LavalinkHarness | undefined;

afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

test("leaving voice ends the guild's search sessions: a later pick answers SEARCH_SESSION_EXPIRED and creates no player", async () => {
  harness = await startLavalinkHarness([fakeTrack("Song A")]);
  const ctx = testContext(harness.manager);
  const found = await ctx.lavalink.manager.nodeManager.nodes.get("fake")?.search({ query: "Song" }, { id: "u1" });
  const session = searchSessions.create({
    userId: "u1",
    guildId: GUILD,
    query: "Song",
    tracks: found?.tracks ?? [],
    voiceChannelId: "v1",
    textChannelId: "t1",
  });
  const otherGuild = searchSessions.create({ ...session, guildId: "999999999999999999" });

  teardownGuild({ ...ctx, client: { user: null }, playerMessages: { delete: () => Promise.resolve() } }, GUILD);

  const pick = Object.assign(recordingInteraction(), {
    customId: `search:select:${session.id}`,
    guildId: GUILD,
    user: { id: "u1" },
    member: { voice: { channelId: "v1" } },
    values: ["0"],
  });
  await handleSearchComponent(pick, ctx);
  expect(pick.responses).toEqual([
    { method: "update", options: { content: ctx.t("SEARCH_SESSION_EXPIRED"), embeds: [], components: [] } },
  ]);
  expect(ctx.lavalink.manager.getPlayer(GUILD)).toBeUndefined();
  expect(searchSessions.get(otherGuild.id)).toBe(otherGuild);
  searchSessions.delete(otherGuild.id);
});
