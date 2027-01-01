import { describe, expect, spyOn, test } from "bun:test";
import type { EmbedBuilder } from "discord.js";
import pkg from "../../package.json";
import { translator } from "../discord/text.ts";
import { logger } from "../logger.ts";
import { fetchLyrics, type LyricsFetch, lyricsQuery, lyricsReply } from "./lyrics.ts";

const t = translator("en");

interface Call {
  url: URL;
  headers: Headers;
  signal: AbortSignal | null | undefined;
}

// lrclib.net is an external HTTP API: the only thing mocked here.
function fakeFetch(responses: Record<string, { status: number; body: unknown }>): LyricsFetch & { calls: Call[] } {
  const calls: Call[] = [];
  const fn = (url: string, init: RequestInit) => {
    const parsed = new URL(url);
    calls.push({ url: parsed, headers: new Headers(init.headers), signal: init.signal });
    const response = responses[parsed.pathname] ?? { status: 404, body: { message: "not found" } };
    return Promise.resolve(Response.json(response.body, { status: response.status }));
  };
  return Object.assign(fn, { calls });
}

const query = { title: "Song", artist: "Artist", durationSec: 201.6 };

describe("lyricsQuery", () => {
  test("cleans the title and author and splits 'Artist - Title'", () => {
    expect(lyricsQuery({ title: "Artist - Song (Official Video)", author: "Uploader - Topic", duration: 201600 })).toEqual(query);
  });

  test("a zero duration is left out", () => {
    expect(lyricsQuery({ title: "Song", author: "Artist VEVO", duration: 0 })).toEqual({ title: "Song", artist: "Artist", durationSec: null });
  });
});

describe("fetchLyrics", () => {
  test("asks the get endpoint with title, artist, rounded duration and the BeatDock user agent", async () => {
    const fetch = fakeFetch({ "/api/get": { status: 200, body: { plainLyrics: "la la" } } });
    expect(await fetchLyrics(query, fetch)).toEqual({ plainLyrics: "la la" });
    expect(fetch.calls).toHaveLength(1);
    const [call] = fetch.calls;
    expect(call?.url.origin).toBe("https://lrclib.net");
    expect(Object.fromEntries(call?.url.searchParams ?? [])).toEqual({ track_name: "Song", artist_name: "Artist", duration: "202" });
    expect(call?.headers.get("User-Agent")).toBe(`BeatDock/${pkg.version}`);
    expect(call?.signal).toBeInstanceOf(AbortSignal);
  });

  test("no duration means no duration parameter", async () => {
    const fetch = fakeFetch({ "/api/get": { status: 200, body: { instrumental: true } } });
    expect(await fetchLyrics({ ...query, durationSec: null }, fetch)).toEqual({ instrumental: true });
    expect(fetch.calls[0]?.url.searchParams.has("duration")).toBe(false);
  });

  test("falls back to the first search result when get has nothing", async () => {
    const fetch = fakeFetch({
      "/api/get": { status: 200, body: { plainLyrics: null, syncedLyrics: null, instrumental: false } },
      "/api/search": { status: 200, body: [{ syncedLyrics: "[00:01.00] hey" }, { plainLyrics: "second" }] },
    });
    expect(await fetchLyrics(query, fetch)).toEqual({ syncedLyrics: "[00:01.00] hey" });
    expect(fetch.calls[1]?.url.searchParams.get("q")).toBe("Song Artist");
    expect(fetch.calls[1]?.headers.get("User-Agent")).toBe(`BeatDock/${pkg.version}`);
  });

  test("falls back to search when get answers 404", async () => {
    const fetch = fakeFetch({ "/api/search": { status: 200, body: [{ plainLyrics: "found" }] } });
    expect(await fetchLyrics(query, fetch)).toEqual({ plainLyrics: "found" });
  });

  test("returns null when neither endpoint has lyrics", async () => {
    expect(await fetchLyrics(query, fakeFetch({ "/api/search": { status: 200, body: [] } }))).toBeNull();
    expect(await fetchLyrics(query, fakeFetch({}))).toBeNull();
    expect(await fetchLyrics(query, fakeFetch({ "/api/search": { status: 200, body: { not: "a list" } } }))).toBeNull();
  });

  test("fields of the wrong type are ignored", async () => {
    const fetch = fakeFetch({
      "/api/get": { status: 200, body: { plainLyrics: 42, instrumental: "yes" } },
      "/api/search": { status: 200, body: [{ syncedLyrics: 7 }] },
    });
    expect(await fetchLyrics(query, fetch)).toEqual({});
    expect(await fetchLyrics(query, fakeFetch({ "/api/search": { status: 200, body: ["junk"] } }))).toBeNull();
  });
});

describe("lyricsReply", () => {
  const track = { title: "Artist - Song", author: "Artist", duration: 200000 };
  const reply = (fetch: LyricsFetch) => lyricsReply(track, t, fetch);
  const embedOf = (result: Awaited<ReturnType<typeof reply>>) => {
    expect("embeds" in result).toBe(true);
    return ("embeds" in result ? (result.embeds[0] as EmbedBuilder) : undefined)?.toJSON();
  };

  test("no result is LYRICS_NOT_FOUND", async () => {
    expect(await reply(fakeFetch({}))).toEqual({ content: t("LYRICS_NOT_FOUND") });
  });

  test("an instrumental track says so", async () => {
    expect(await reply(fakeFetch({ "/api/get": { status: 200, body: { instrumental: true, plainLyrics: "" } } }))).toEqual({
      content: t("LYRICS_INSTRUMENTAL"),
    });
  });

  test("a search hit without any lyrics is LYRICS_NOT_FOUND", async () => {
    expect(await reply(fakeFetch({ "/api/search": { status: 200, body: [{ plainLyrics: null }] } }))).toEqual({
      content: t("LYRICS_NOT_FOUND"),
    });
  });

  test("a network error is LYRICS_NOT_FOUND", async () => {
    const logged = spyOn(logger, "error").mockImplementation(() => undefined);
    expect(await reply(() => Promise.reject(new Error("offline")))).toEqual({ content: t("LYRICS_NOT_FOUND") });
    expect(logged).toHaveBeenCalledTimes(1);
    logged.mockRestore();
  });

  test("plain lyrics win over synced ones and the footer names the raw track", async () => {
    const embed = embedOf(await reply(fakeFetch({ "/api/get": { status: 200, body: { plainLyrics: "plain", syncedLyrics: "synced" } } })));
    expect(embed?.title).toBe("🎤 Lyrics");
    expect(embed?.description).toBe("plain");
    expect(embed?.footer?.text).toBe("Artist - Song — Artist");
  });

  test("synced lyrics are used when there are no plain ones", async () => {
    const embed = embedOf(await reply(fakeFetch({ "/api/get": { status: 200, body: { syncedLyrics: "synced" } } })));
    expect(embed?.description).toBe("synced");
  });

  test("lyrics are markdown-escaped so they cannot fake links or formatting", async () => {
    const lyrics = "[free nitro](https://evil.example) **bold** _it_ `code` ~~s~~ ||spoiler||\n> quote\n# heading";
    const embed = embedOf(await reply(fakeFetch({ "/api/get": { status: 200, body: { plainLyrics: lyrics } } })));
    expect(embed?.description).toBe(
      "\\[free nitro\\]\\(https://evil.example\\) \\*\\*bold\\*\\* \\_it\\_ \\`code\\` \\~\\~s\\~\\~ \\|\\|spoiler\\|\\|\n\\> quote\n\\# heading",
    );
  });

  test("long lyrics are cut to the 4096-character embed description limit", async () => {
    const embed = embedOf(await reply(fakeFetch({ "/api/get": { status: 200, body: { plainLyrics: "a*".repeat(3000) } } })));
    const description = embed?.description ?? "";
    expect(description.length).toBeLessThanOrEqual(4096);
    expect(description.length).toBeGreaterThan(4000);
    expect(description.endsWith("…")).toBe(true);
  });
});
