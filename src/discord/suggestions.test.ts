import { afterEach, describe, expect, test } from "bun:test";
import type { Interaction } from "discord.js";
import type { PlayedTrack } from "../history/store.ts";
import { fakeTrack } from "../testing/fakeLavalink.ts";
import { GUILD, type LavalinkHarness, startLavalinkHarness } from "../testing/lavalinkHarness.ts";
import type { BotContext } from "./context.ts";
import { routeInteraction } from "./router.ts";
import { type Song, SongSuggestions, suggestSongs, toChoice } from "./suggestions.ts";

const song = (title: string, uri = `https://youtu.be/${title}`): Song => ({ title, author: "Artist", uri, durationMs: 61_000 });

// Tiny pause and deadline; searches that must stay open are released by the test.
function source(pauseMs = 2) {
  const clock = { now: 0 };
  const searched: string[] = [];
  const suggestions = new SongSuggestions(() => clock.now, pauseMs, 20);
  const reply = { run: (query: string): Promise<Song[]> => Promise.resolve([song(query)]) };
  const find = (text: string, user = "u1") => suggestions.find(user, text, (query) => (searched.push(query), reply.run(query)));
  return { clock, searched, reply, find };
}

describe("SongSuggestions limits searches", () => {
  test("only the last text of someone typing is searched", async () => {
    const { find, searched } = source();
    expect(await Promise.all([find("daf"), find("daft"), find("daft punk")])).toEqual([undefined, undefined, [song("daft punk")]]);
    expect(searched).toEqual(["daft punk"]);
  });

  test("the same text is searched once for everyone, until half an hour later", async () => {
    const { find, searched, clock } = source();
    await Promise.all([find("Daft  Punk", "u1"), find("daft punk", "u2")]);
    await find("DAFT PUNK", "u3");
    expect(searched).toEqual(["daft punk"]);
    clock.now = 31 * 60_000;
    await find("daft punk");
    expect(searched).toHaveLength(2);
  });

  test("keeps 500 answers", async () => {
    const { find, searched, clock } = source(0);
    // 3 s apart: inside the limits, and all of them inside the half hour.
    for (let i = 0; i <= 500; i++) {
      clock.now = i * 3000;
      await find(`song ${i}`, `person${i}`);
    }
    clock.now += 3000;
    await find("song 500");
    await find("song 0");
    expect(searched).toHaveLength(502);
  });

});

describe("SongSuggestions holds back", () => {
  test("one person gets 8 searches a minute, everyone together 20", async () => {
    const { find, searched, clock } = source();
    for (let i = 0; i < 12; i++) await find(`alone ${i}`, "u1");
    expect(searched).toHaveLength(8);
    for (let i = 0; i < 20; i++) await find(`other ${i}`, `person${i}`);
    expect(searched).toHaveLength(20);
    clock.now = 60_000;
    await find("a minute later", "u1");
    expect(searched).toHaveLength(21);
  });

  test("at most two searches run at once", async () => {
    const { find, searched, reply } = source();
    const open = Promise.withResolvers<Song[]>();
    reply.run = () => open.promise;
    await Promise.all(["one", "two", "three", "four"].map((text) => find(text, text)));
    expect(searched).toHaveLength(2);
    open.resolve([]);
  });

  test("a failure stops searching for two minutes", async () => {
    const { find, searched, reply, clock } = source();
    reply.run = () => Promise.reject(new Error("429"));
    expect(await find("something")).toEqual([]);
    await find("something else");
    expect(searched).toHaveLength(1);
    clock.now = 121_000;
    await find("and again");
    expect(searched).toHaveLength(2);
  });

  test("a slow search is not waited for, but its answer is kept", async () => {
    const { find, searched, reply } = source();
    const open = Promise.withResolvers<Song[]>();
    reply.run = () => open.promise;
    expect(await find("slow song")).toEqual([]);
    open.resolve([song("slow song")]);
    expect(await find("slow song")).toEqual([song("slow song")]);
    expect(searched).toHaveLength(1);
  });
});

test("a choice fits Discord's 100 characters", () => {
  expect(toChoice(song("A *b* [c]", "https://youtu.be/x"))).toEqual({ name: "A *b* [c] - Artist (1:01)", value: "https://youtu.be/x" });
  expect(toChoice({ title: "t".repeat(300), author: "a".repeat(300), uri: "https://x.example/", durationMs: 0 }).name).toHaveLength(100);
});

let harness: LavalinkHarness | undefined;

afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

interface Setup {
  allowedRoles?: string[];
  available?: boolean;
  played?: Song[];
  guildId?: string | null;
}

async function ask(text: string, { allowedRoles = [], available = true, played = [], guildId = GUILD }: Setup = {}) {
  harness ??= await startLavalinkHarness(["Song A", "Song B", "Song C", "Song D", "Song E", "Song F"].map((title) => fakeTrack(title)));
  const answers: { name: string; value: string }[][] = [];
  const asked: string[] = [];
  const interaction = {
    guildId,
    user: { id: "u1" },
    member: { roles: ["2"] },
    memberPermissions: { has: () => false },
    options: { getFocused: () => text },
    respond: (choices: { name: string; value: string }[]) => Promise.resolve(answers.push(choices)),
  };
  const list = (guild: string) => {
    asked.push(guild);
    return played.map((entry): PlayedTrack => ({ ...entry, guildId: guild, source: null, requesterId: null, autoplay: false, playedAt: 0 }));
  };
  const before = harness.fake.requests.length;
  const ctx = { config: { allowedRoles }, history: { list }, lavalink: { manager: harness.manager, isAvailable: () => available } };
  await suggestSongs(interaction, ctx, new SongSuggestions(Date.now, 1, 1000));
  expect(answers).toHaveLength(1);
  const searches = harness.fake.requests.slice(before).filter(({ path }) => path === "/v4/loadtracks").length;
  return { choices: answers[0] ?? [], searches, asked };
}

describe("suggestSongs", () => {
  test("offers five songs whose value is their link", async () => {
    const { choices, searches } = await ask("song");
    expect(choices).toHaveLength(5);
    expect(choices[0]).toEqual({ name: "Song A - Fake Artist (3:00)", value: "https://www.youtube.com/watch?v=song-a" });
    expect(searches).toBe(1);
  });

  test("puts songs this server played first, once each", async () => {
    const played = [song("Song Old"), song("Song Old"), song("Other")];
    const { choices, asked } = await ask("song", { played });
    expect(choices.map(({ name }) => name.split(" - ")[0])).toEqual(["Song Old", "Song A", "Song B", "Song C", "Song D"]);
    expect(asked).toEqual([GUILD]);
  });

  test.each(["https://youtu.be/x", "www.youtube.com/x", "youtu.be/x", "ytsearch:song", "deezer: song", "so", "x".repeat(101)])("does not search %p", async (text) => {
    expect(await ask(text, { played: [song("song")] })).toMatchObject({ choices: [], searches: 0 });
  });

  test("gives nothing to someone without the role, or outside a server", async () => {
    expect(await ask("song", { allowedRoles: ["1"], played: [song("song")] })).toMatchObject({ choices: [], searches: 0 });
    expect(await ask("song", { guildId: null })).toMatchObject({ choices: [], searches: 0 });
    expect((await ask("song", { allowedRoles: ["2"] })).searches).toBe(1);
  });

  test("a colon in a title is no link", async () => {
    expect((await ask("Re:Zero opening")).searches).toBe(1);
  });

  test("without Lavalink only history answers, leaving out links too long for Discord", async () => {
    const played = [song("Old Long", `https://x.example/${"u".repeat(100)}`), song("Old Song")];
    expect(await ask("old", { available: false, played })).toMatchObject({ choices: [{ name: "Old Song - Artist (1:01)", value: "https://youtu.be/Old Song" }], searches: 0 });
  });

  test("any failure gives an empty list", async () => {
    const answers: unknown[] = [];
    const interaction = { guildId: GUILD, user: { id: "u1" }, member: null, memberPermissions: null, options: { getFocused: () => "song" }, respond: (choices: unknown) => Promise.resolve(answers.push(choices)) };
    const list = () => {
      throw new Error("database is locked");
    };
    const manager = {} as BotContext["lavalink"]["manager"];
    await suggestSongs(interaction, { config: { allowedRoles: [] }, history: { list }, lavalink: { manager, isAvailable: () => false } });
    expect(answers).toEqual([[]]);
  });
});

test("the router answers autocomplete, and survives a late answer", async () => {
  const answers: unknown[] = [];
  const interaction = {
    isChatInputCommand: () => false,
    isButton: () => false,
    isStringSelectMenu: () => false,
    isAutocomplete: () => true,
    guildId: GUILD,
    user: { id: "u1" },
    member: null,
    memberPermissions: null,
    options: { getFocused: () => "no" },
    respond: (choices: unknown) => (answers.push(choices), Promise.reject(new Error("Unknown interaction"))),
  };
  await routeInteraction(interaction as unknown as Interaction, { config: { allowedRoles: [] } } as unknown as BotContext);
  expect(answers[0]).toEqual([]);
});
