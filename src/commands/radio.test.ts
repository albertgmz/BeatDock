import { afterEach, describe, expect, test } from "bun:test";
import { MessageFlags } from "discord.js";
import { translator } from "../discord/text.ts";
import { fakeTrack } from "../testing/fakeLavalink.ts";
import { GUILD, type LavalinkHarness, lastContent, recordingInteraction, startLavalinkHarness, testContext } from "../testing/lavalinkHarness.ts";
import { radio } from "./radio.ts";

const t = translator("en");
const ephemeral = (content: string) => ({ method: "reply", options: { content, flags: MessageFlags.Ephemeral } });
const mixUrl = (id: string): string => `https://www.youtube.com/watch?v=${id}&list=RD${id}`;

let harness: LavalinkHarness | undefined;

afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

async function setup(options: { available?: boolean } = {}) {
  harness = await startLavalinkHarness(["Song A", "Song B"].map((title) => fakeTrack(title)));
  const { fake, manager } = harness;
  fake.addPlaylist(mixUrl("song-a"), "Mix", ["Song A", "Mix One", "Mix Two"].map((title) => fakeTrack(title)));
  const ctx = testContext(manager, options);
  return { ctx, queued: () => manager.getPlayer(GUILD)?.queue.tracks.map((track) => track.info.title) ?? [], player: () => manager.getPlayer(GUILD) };
}

function slash(song: string | null, voice: string | null = "v1") {
  return Object.assign(recordingInteraction(), {
    guildId: GUILD,
    channelId: "t1",
    user: { id: "u1" },
    member: { voice: { channelId: voice } },
    options: { getString: () => song },
  });
}

describe("/radio", () => {
  test("with a song: plays it, then its mix, and says it in public without pinging anyone", async () => {
    const { ctx, player, queued } = await setup();
    const interaction = slash("Song A");
    await radio(interaction, ctx);
    expect(player()?.queue.current?.info.title).toBe("Song A");
    expect(player()?.queue.current?.requester).toEqual({ id: "u1" });
    expect(queued()).toEqual(["Mix One", "Mix Two"]);
    expect(interaction.responses).toEqual([
      { method: "deferReply", options: undefined },
      { method: "editReply", options: { content: t("RADIO_STARTED", "Song A", 2), allowedMentions: { parse: [] } } },
    ]);
  });

  test("with a song while another plays: goes behind the queue, and its mix behind it", async () => {
    const { ctx, player, queued } = await setup();
    await radio(slash("Song B"), ctx);
    await radio(slash("Song A"), ctx);
    expect(player()?.queue.current?.info.title).toBe("Song B");
    expect(queued()).toEqual(["Song A", "Mix One", "Mix Two"]);
  });

  test("without a song: goes on from the current one", async () => {
    const { ctx, queued } = await setup();
    await radio(slash("Song A"), ctx);
    await ctx.lavalink.manager.getPlayer(GUILD)?.queue.splice(0, 2);
    const interaction = slash(null);
    await radio(interaction, ctx);
    expect(queued()).toEqual(["Mix One", "Mix Two"]);
    expect(lastContent(interaction.responses)).toBe(t("RADIO_STARTED", "Song A", 2));
  });

  test("a song without a mix still plays", async () => {
    const { ctx, player } = await setup();
    const interaction = slash("Song B");
    await radio(interaction, ctx);
    expect(player()?.queue.current?.info.title).toBe("Song B");
    expect(lastContent(interaction.responses)).toBe(t("RADIO_UNAVAILABLE", "Song B"));
  });

  test("a song nobody knows starts nothing", async () => {
    const { ctx, player } = await setup();
    const interaction = slash("nothing matches");
    await radio(interaction, ctx);
    expect(lastContent(interaction.responses)).toBe(t("NO_RESULTS"));
    expect(player()?.queue.current ?? null).toBeNull();
  });
});

describe("/radio is refused", () => {
  test("outside voice, for a blocked address, and with nothing to start from", async () => {
    const { ctx, player } = await setup();
    const cases = [
      [slash("Song A", null), "NOT_IN_VOICE"],
      [slash("http://127.0.0.1/x"), "QUERY_NOT_ALLOWED"],
      [slash(null), "NOTHING_PLAYING"],
    ] as const;
    for (const [interaction, key] of cases) {
      await radio(interaction, ctx);
      expect(interaction.responses).toEqual([ephemeral(t(key))]);
    }
    expect(player()).toBeUndefined();
  });

  test("without Lavalink", async () => {
    const { ctx } = await setup({ available: false });
    const interaction = slash("Song A");
    await radio(interaction, ctx);
    expect(interaction.responses).toEqual([ephemeral(t("LAVALINK_UNAVAILABLE"))]);
  });

  test("from another voice channel, leaving the queue alone", async () => {
    const { ctx, queued } = await setup();
    await radio(slash("Song A"), ctx);
    const interaction = slash("Song B", "v2");
    await radio(interaction, ctx);
    expect(lastContent(interaction.responses)).toBe(t("ERROR_SAME_VOICE_CHANNEL"));
    expect(queued()).toEqual(["Mix One", "Mix Two"]);
  });
});
