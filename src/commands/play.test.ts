import { afterEach, describe, expect, test } from "bun:test";
import { MessageFlags } from "discord.js";
import { withLavalinkErrors } from "../discord/guildPlayer.ts";
import { searchSessions } from "../discord/searchSessions.ts";
import { escapeText, translator } from "../discord/text.ts";
import { fakeTrack } from "../testing/fakeLavalink.ts";
import { GUILD, type LavalinkHarness, recordingInteraction, startLavalinkHarness, testContext } from "../testing/lavalinkHarness.ts";
import { play, playCommand, playCommands } from "./play.ts";
import { search, searchCommand } from "./search.ts";

const t = translator("en");
const ephemeral = (content: string) => ({ method: "reply", options: { content, flags: MessageFlags.Ephemeral } });

let harness: LavalinkHarness | undefined;

afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

async function setup(titles: string[] = ["Song A", "Song B", "Song C"], options: { available?: boolean; hasPlayerMessage?: boolean } = {}) {
  harness = await startLavalinkHarness(titles.map((title) => fakeTrack(title)));
  return { h: harness, ctx: testContext(harness.manager, options) };
}

function slash(query: string, { next = null, voice = "v1" }: { next?: boolean | null; voice?: string | null } = {}) {
  return Object.assign(recordingInteraction(), {
    guildId: GUILD,
    channelId: "t1",
    user: { id: "u1" },
    member: { voice: { channelId: voice } },
    options: { getString: () => query, getBoolean: () => next },
  });
}

describe("command data", () => {
  test("/play keeps the 2.x options and is guild-only", () => {
    expect(playCommand.data.toJSON()).toMatchObject({
      name: "play",
      description: "Plays a song from YouTube.",
      contexts: [0],
      options: [
        { name: "query", description: "The song to play (URL or search query).", type: 3, required: true, max_length: 500, autocomplete: true },
        { name: "next", description: "Add the song to play next in the queue.", type: 5, required: false },
      ],
    });
  });

  test("/search keeps the 2.x option and is guild-only", () => {
    const data = searchCommand.data.toJSON();
    expect(data).toMatchObject({
      name: "search",
      description: "Search for music and select tracks to add to the queue.",
      contexts: [0],
      options: [{ name: "query", description: "Search query for music (max 200 characters).", type: 3, required: true }],
    });
    expect(JSON.stringify(data)).not.toContain("max_length");
  });

  test("the play group holds /play and /search", () => {
    expect(playCommands.map((command) => command.data.name)).toEqual(["play", "search", "radio"]);
  });
});

describe("/play", () => {
  test("outside voice is refused first, before the query is looked at", async () => {
    const { ctx } = await setup();
    const interaction = slash("http://127.0.0.1/x", { voice: null });
    await play(interaction, ctx);
    expect(interaction.responses).toEqual([ephemeral(t("NOT_IN_VOICE"))]);
  });

  test("a query pointing at a private address is refused", async () => {
    const { ctx } = await setup();
    const interaction = slash("http://127.0.0.1/x");
    await play(interaction, ctx);
    expect(interaction.responses).toEqual([ephemeral(t("QUERY_NOT_ALLOWED"))]);
  });

  test("an unavailable Lavalink is refused", async () => {
    const { ctx } = await setup(undefined, { available: false });
    const interaction = slash("Song A");
    await play(interaction, ctx);
    expect(interaction.responses).toEqual([ephemeral(t("LAVALINK_UNAVAILABLE"))]);
  });

  test("plays the first result in a new player and answers publicly with mentions off", async () => {
    const { h, ctx } = await setup();
    const interaction = slash("Song");
    await play(interaction, ctx);

    expect(interaction.responses).toEqual([
      { method: "deferReply", options: undefined },
      { method: "editReply", options: { content: "Added **Song A** to the queue.", allowedMentions: { parse: [] } } },
    ]);
    const player = h.manager.getPlayer(GUILD);
    expect(player).toMatchObject({ voiceChannelId: "v1", textChannelId: "t1", volume: 80 });
    expect(player?.queue.current?.info.title).toBe("Song A");
    expect(player?.queue.current?.requester).toEqual({ id: "u1" });
    expect(player?.queue.tracks).toEqual([]);
  });

  test("next puts the song in front of the queue", async () => {
    const { h, ctx } = await setup();
    await play(slash("Song A"), ctx);
    await play(slash("Song B"), ctx);
    const interaction = slash("Song C", { next: true });
    await play(interaction, ctx);
    expect(h.manager.getPlayer(GUILD)?.queue.tracks.map((track) => track.info.title)).toEqual(["Song C", "Song B"]);
    expect(interaction.responses.at(-1)?.options).toMatchObject({ content: "Added **Song C** to play next." });
  });

  test("a pasted link without https:// is normalised and played", async () => {
    harness = await startLavalinkHarness([fakeTrack("Linked", { uri: "https://1.1.1.1/song" })]);
    const interaction = slash("1.1.1.1/song");
    await play(interaction, testContext(harness.manager));
    expect(harness.manager.getPlayer(GUILD)?.queue.current?.info.title).toBe("Linked");
  });

  test("a title cannot break the markdown of the reply", async () => {
    const title = "<@123> *x*](https://evil.example) `y`";
    const { ctx } = await setup([title]);
    const interaction = slash("x");
    await play(interaction, ctx);
    expect(interaction.responses.at(-1)?.options).toEqual({
      content: `Added **${escapeText(title)}** to the queue.`,
      allowedMentions: { parse: [] },
    });
  });
});

describe("/play", () => {
  test("the bot in another voice channel is refused and the queue is untouched", async () => {
    const { h, ctx } = await setup();
    await play(slash("Song A", { voice: "v2" }), ctx);
    const interaction = slash("Song B");
    await play(interaction, ctx);
    expect(interaction.responses.at(-1)).toEqual({ method: "editReply", options: { content: t("ERROR_SAME_VOICE_CHANNEL") } });
    expect(h.manager.getPlayer(GUILD)?.queue.tracks).toEqual([]);
  });

  test("no results answers NO_RESULTS and shows no player", async () => {
    const { ctx } = await setup();
    const interaction = slash("nothing matches");
    await play(interaction, ctx);
    expect(interaction.responses.at(-1)?.options).toMatchObject({ content: t("NO_RESULTS") });
    expect(ctx.playerMessageCalls).toEqual([]);
  });

  test("refreshes an existing player message", async () => {
    const { ctx } = await setup(undefined, { hasPlayerMessage: true });
    await play(slash("Song A"), ctx);
    expect(ctx.playerMessageCalls).toEqual([`update ${GUILD}`]);
  });
});

describe("withLavalinkErrors", () => {
  test("a Lavalink failure after the defer edits the reply with the matching message", async () => {
    const interaction = Object.assign(recordingInteraction(), { deferred: true });
    await withLavalinkErrors(interaction, { t }, "play", () => Promise.reject(new Error("No available Node")));
    expect(interaction.responses).toEqual([{ method: "editReply", options: { content: t("LAVALINK_UNAVAILABLE") } }]);
  });

  test("an expired interaction gets no reply", async () => {
    const interaction = recordingInteraction();
    await withLavalinkErrors(interaction, { t }, "play", () => Promise.reject(Object.assign(new Error("Unknown interaction"), { code: 10062 })));
    expect(interaction.responses).toEqual([]);
  });
});

describe("/search", () => {
  test("the query is checked before voice, in 2.x order", async () => {
    const { ctx } = await setup();
    const empty = slash("   ", { voice: null });
    await search(empty, ctx);
    expect(empty.responses).toEqual([ephemeral(t("SEARCH_EMPTY_QUERY"))]);

    const long = slash("a".repeat(201), { voice: null });
    await search(long, ctx);
    expect(long.responses).toEqual([ephemeral(t("SEARCH_QUERY_TOO_LONG"))]);

    const blocked = slash("http://127.0.0.1/x", { voice: null });
    await search(blocked, ctx);
    expect(blocked.responses).toEqual([ephemeral(t("QUERY_NOT_ALLOWED"))]);
  });

  test("outside voice or without Lavalink is refused", async () => {
    const { ctx } = await setup();
    const outside = slash("Song", { voice: null });
    await search(outside, ctx);
    expect(outside.responses).toEqual([ephemeral(t("NOT_IN_VOICE"))]);

    const down = testContext(ctx.lavalink.manager, { available: false });
    const interaction = slash("Song");
    await search(interaction, down);
    expect(interaction.responses).toEqual([ephemeral(t("LAVALINK_UNAVAILABLE"))]);
  });

  test("shows the first page privately and keeps the results for the picker", async () => {
    const { h, ctx } = await setup();
    const interaction = slash("  Song  ");
    await search(interaction, ctx);

    expect(interaction.responses[0]).toEqual({ method: "deferReply", options: { flags: MessageFlags.Ephemeral } });
    const view = interaction.responses[1]?.options as { embeds: { toJSON(): { description?: string } }[]; components: unknown[] };
    expect(view.embeds[0]?.toJSON().description).toBe("Search: **Song**");
    const select = (view.components[0] as { toJSON(): { components: { custom_id: string }[] } }).toJSON().components[0];
    const sessionId = select?.custom_id.split(":")[2] ?? "";
    expect(searchSessions.get(sessionId)).toMatchObject({
      userId: "u1",
      guildId: GUILD,
      query: "Song",
      voiceChannelId: "v1",
      textChannelId: "t1",
    });
    expect(searchSessions.get(sessionId)?.tracks.map((track) => track.info.title)).toEqual(["Song A", "Song B", "Song C"]);
    const player = h.manager.getPlayer(GUILD);
    expect(player?.connected).toBe(false);
    expect(player?.queue.current).toBeNull();
  });

  test("no results drops the player it created", async () => {
    const { h, ctx } = await setup();
    const interaction = slash("nothing matches");
    await search(interaction, ctx);
    expect(interaction.responses.at(-1)).toEqual({ method: "editReply", options: { content: t("NO_RESULTS") } });
    expect(h.manager.getPlayer(GUILD)).toBeUndefined();
  });

  test("no results keeps a player that was already there", async () => {
    const { h, ctx } = await setup();
    const player = h.manager.createPlayer({ guildId: GUILD, voiceChannelId: "v1" });
    await search(slash("nothing matches"), ctx);
    expect(h.manager.getPlayer(GUILD)).toBe(player);
  });
});

describe("/search", () => {
  test("the bot in another voice channel is refused", async () => {
    const { h, ctx } = await setup();
    h.manager.createPlayer({ guildId: GUILD, voiceChannelId: "v2" });
    const interaction = slash("Song");
    await search(interaction, ctx);
    expect(interaction.responses.at(-1)).toEqual({ method: "editReply", options: { content: t("ERROR_SAME_VOICE_CHANNEL") } });
  });
});
