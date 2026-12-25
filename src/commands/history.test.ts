import { afterEach, describe, expect, test } from "bun:test";
import { InteractionContextType } from "discord.js";
import { translator } from "../discord/text.ts";
import type { Database } from "bun:sqlite";
import { openDatabase } from "../db.ts";
import { type HistoryStore, openHistoryStore, type PlayedTrack } from "../history/store.ts";
import { historyCommand, historyMessage } from "./history.ts";

const t = translator("en");
const GUILD = "111111111111111111";
const USER = "444444444444444444";
const PLAYED_AT = 1_700_000_000_000;

let db: Database | undefined;

afterEach(() => {
  db?.close();
  db = undefined;
});

function entry(title: string, overrides: Partial<PlayedTrack> = {}): PlayedTrack {
  return {
    guildId: GUILD,
    title,
    author: "Artist",
    uri: `https://example.com/${encodeURIComponent(title)}`,
    source: "youtube",
    durationMs: 1000,
    requesterId: USER,
    autoplay: false,
    playedAt: PLAYED_AT,
    ...overrides,
  };
}

function storeWith(entries: PlayedTrack[]): HistoryStore {
  db = openDatabase(":memory:");
  const store = openHistoryStore(db);
  for (const played of entries) store.record(played);
  return store;
}

function numbered(count: number): PlayedTrack[] {
  return Array.from({ length: count }, (_, i) => entry(`Song ${i + 1}`));
}

function customIds(message: ReturnType<typeof historyMessage>): (string | undefined)[][] {
  return message.components.map((row) => row.toJSON().components.map((c) => ("custom_id" in c ? c.custom_id : undefined)));
}

describe("historyMessage", () => {
  test("an empty history is a plain message", () => {
    const message = historyMessage(storeWith([]), GUILD, 1, t);
    expect(message).toMatchObject({ content: "No songs have been saved yet.", embeds: [], components: [] });
  });

  test("lists newest first: linked title, author, who asked for it and when", () => {
    const history = storeWith([entry("Song A"), entry("Song B", { requesterId: null, autoplay: true, playedAt: PLAYED_AT + 60_000 })]);
    const message = historyMessage(history, GUILD, 1, t);
    expect(message.embeds[0]?.toJSON()).toMatchObject({
      title: "Playback history",
      description: [
        "1. [Song B](https://example.com/Song%20B) — Artist · 📻 Autoplay · <t:1700000060:R>",
        `2. [Song A](https://example.com/Song%20A) — Artist · <@${USER}> · <t:1700000000:R>`,
      ].join("\n"),
      footer: { text: "Page 1/1 • 2 saved" },
    });
    expect(message.components).toEqual([]);
  });

  test("never pings anyone", () => {
    expect(historyMessage(storeWith([entry("Song A")]), GUILD, 1, t).allowedMentions).toEqual({ parse: [] });
  });

  test("a track without a requester or link shows just its title and author", () => {
    const message = historyMessage(storeWith([entry("Song A", { requesterId: null, uri: null })]), GUILD, 1, t);
    expect(message.embeds[0]?.toJSON().description).toBe("1. Song A — Artist · <t:1700000000:R>");
  });

  test("escapes markdown and masked links in titles and authors", () => {
    const history = storeWith([entry("a](https://evil.example) *b*", { author: "> _x_", uri: null })]);
    expect(historyMessage(history, GUILD, 1, t).embeds[0]?.toJSON().description).toBe(
      "1. a\\]\\(https://evil.example\\) \\*b\\* — \\> \\_x\\_ · <@444444444444444444> · <t:1700000000:R>",
    );
  });

  test("pages ten at a time with buttons that point at the neighbouring pages", () => {
    const message = historyMessage(storeWith(numbered(25)), GUILD, 2, t);
    const embed = message.embeds[0]?.toJSON();
    const lines = embed?.description?.split("\n") ?? [];
    expect(lines).toHaveLength(10);
    expect(lines[0]).toStartWith("11. [Song 15]");
    expect(lines[9]).toStartWith("20. [Song 6]");
    expect(embed?.footer?.text).toBe("Page 2/3 • 25 saved");
    expect(customIds(message)).toEqual([["history:first:1", "history:prev:1", "history:next:3", "history:last:3"]]);
  });

  test("a page past the end shows the last one, with the forward buttons disabled", () => {
    const message = historyMessage(storeWith(numbered(25)), GUILD, 99, t);
    expect(message.embeds[0]?.toJSON().footer?.text).toBe("Page 3/3 • 25 saved");
    const disabled = message.components[0]?.toJSON().components.map((c) => ("disabled" in c ? c.disabled : undefined));
    expect(disabled).toEqual([false, false, true, true]);
  });

  test("stays within Discord's description limit with very long links", () => {
    const long = `https://example.com/${"x".repeat(2000)}`;
    const history = storeWith(Array.from({ length: 10 }, (_, i) => entry(`*Song ${i}*`.repeat(10), { uri: long, author: "_".repeat(60) })));
    const description = historyMessage(history, GUILD, 1, t).embeds[0]?.toJSON().description ?? "";
    expect(description.length).toBeLessThanOrEqual(4096);
    expect(description.split("\n")).toHaveLength(10);
  });
});

describe("historyMessage of a long history", () => {
  test("shows only the last 50 of a longer history", () => {
    const message = historyMessage(storeWith(numbered(60)), GUILD, 99, t);
    const embed = message.embeds[0]?.toJSON();
    expect(embed?.footer?.text).toBe("Page 5/5 • 50 saved");
    expect(embed?.description?.split("\n").at(-1)).toStartWith("50. [Song 11]");
  });
});

describe("historyCommand", () => {
  test("is a guild-only /history", () => {
    const data = historyCommand.data.toJSON();
    expect(data).toMatchObject({ name: "history", contexts: [InteractionContextType.Guild] });
  });
});
