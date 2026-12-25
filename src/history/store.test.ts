import { afterEach, describe, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Track } from "lavalink-client";
import { openDatabase } from "../db.ts";
import { type HistoryStore, openHistoryStore, type PlayedTrack, playedEntry } from "./store.ts";

const GUILD = "111111111111111111";
const OTHER = "999999999999999999";

let db: Database | undefined;
let tempDir: string | undefined;

afterEach(() => {
  db?.close();
  db = undefined;
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
  tempDir = undefined;
});

function entry(title: string, overrides: Partial<PlayedTrack> = {}): PlayedTrack {
  return {
    guildId: GUILD,
    title,
    author: "Artist",
    uri: `https://example.com/${title}`,
    source: "youtube",
    durationMs: 180_000,
    requesterId: "444444444444444444",
    autoplay: false,
    playedAt: 1_700_000_000_000,
    ...overrides,
  };
}

function memoryStore(limit?: number): HistoryStore {
  db = openDatabase(":memory:");
  return openHistoryStore(db, limit);
}

describe("openHistoryStore", () => {
  test("lists a guild's tracks newest first, with every field round-tripped", () => {
    const history = memoryStore();
    const autoplayed = entry("B", { requesterId: null, autoplay: true, uri: null, source: null, playedAt: 1_700_000_100_000 });
    history.record(entry("A"));
    history.record(autoplayed);
    expect(history.list(GUILD, { limit: 10, offset: 0 })).toEqual([autoplayed, entry("A")]);
  });

  test("keeps guilds apart", () => {
    const history = memoryStore();
    history.record(entry("A"));
    history.record(entry("X", { guildId: OTHER }));
    expect(history.count(GUILD)).toBe(1);
    expect(history.list(OTHER, { limit: 10, offset: 0 }).map((row) => row.title)).toEqual(["X"]);
    expect(history.count("123")).toBe(0);
  });

  test("remove deletes one guild's tracks and keeps the others", () => {
    const history = memoryStore();
    history.record(entry("A"));
    history.record(entry("B"));
    history.record(entry("X", { guildId: OTHER }));
    history.remove(GUILD);
    expect(history.count(GUILD)).toBe(0);
    expect(history.count(OTHER)).toBe(1);
  });

  test("pages with limit and offset", () => {
    const history = memoryStore();
    for (const title of ["1", "2", "3", "4", "5"]) history.record(entry(title));
    expect(history.list(GUILD, { limit: 2, offset: 0 }).map((row) => row.title)).toEqual(["5", "4"]);
    expect(history.list(GUILD, { limit: 2, offset: 4 }).map((row) => row.title)).toEqual(["1"]);
    expect(history.list(GUILD, { limit: 2, offset: 6 })).toEqual([]);
  });

  test("keeps 5000 tracks per guild by default, dropping the oldest", () => {
    const history = memoryStore();
    history.record(entry("other", { guildId: OTHER }));
    for (let i = 1; i <= 5005; i++) history.record(entry(`Song ${i}`));
    expect(history.count(GUILD)).toBe(5000);
    const titles = history.list(GUILD, { limit: 6000, offset: 0 }).map((row) => row.title);
    expect(titles[0]).toBe("Song 5005");
    expect(titles.at(-1)).toBe("Song 6");
    expect(history.count(OTHER)).toBe(1);
  });

  test("the cap is configurable", () => {
    const history = memoryStore(2);
    for (const title of ["1", "2", "3"]) history.record(entry(title));
    expect(history.list(GUILD, { limit: 10, offset: 0 }).map((row) => row.title)).toEqual(["3", "2"]);
  });

  test("keeps rows across reopen", () => {
    tempDir = mkdtempSync(join(tmpdir(), "beatdock-history-"));
    const path = join(tempDir, "beatdock.sqlite");
    const first = openDatabase(path);
    openHistoryStore(first).record(entry("A"));
    first.close();

    db = openDatabase(path);
    expect(openHistoryStore(db).list(GUILD, { limit: 10, offset: 0 })).toEqual([entry("A")]);
  });
});

describe("stats", () => {
  const HOUR = 3_600_000;
  const START = 1_700_000_000_000 - (1_700_000_000_000 % HOUR);

  test("adds up the plays since a moment, for one guild or all of them", () => {
    const history = memoryStore();
    history.record(entry("too old", { playedAt: START - 1 }));
    history.record(entry("A", { playedAt: START, durationMs: 1000 }));
    history.record(entry("B", { playedAt: START + HOUR - 1, durationMs: 0, source: "twitch" }));
    history.record(entry("A", { playedAt: START + 2 * HOUR, durationMs: 1000, requesterId: "5" }));
    history.record(entry("A", { playedAt: START + 2 * HOUR, durationMs: 1000, requesterId: null, autoplay: true }));
    history.record(entry("X", { guildId: OTHER, playedAt: START + HOUR, durationMs: 500, author: "Other" }));
    expect(history.stats(START, GUILD)).toEqual({
      plays: 4,
      durationMs: 3000,
      tracks: [
        { title: "A", author: "Artist", uri: "https://example.com/A", plays: 3 },
        { title: "B", author: "Artist", uri: "https://example.com/B", plays: 1 },
      ],
      artists: [{ author: "Artist", plays: 4 }],
      requesters: [
        { id: "444444444444444444", plays: 2 },
        { id: "5", plays: 1 },
      ],
      sources: [
        { source: "youtube", plays: 3 },
        { source: "twitch", plays: 1 },
      ],
      hours: [
        { start: START, plays: 2 },
        { start: START + 2 * HOUR, plays: 2 },
      ],
    });
    const all = history.stats(START);
    expect(all).toMatchObject({ plays: 5, durationMs: 3500, artists: [{ author: "Artist", plays: 4 }, { author: "Other", plays: 1 }] });
    expect(all.hours.map((hour) => hour.plays)).toEqual([2, 1, 2]);
  });

  test("without plays everything is zero or empty", () => {
    expect(memoryStore().stats(0, GUILD)).toEqual({ plays: 0, durationMs: 0, tracks: [], artists: [], requesters: [], sources: [], hours: [] });
  });

  test("lists hold five entries, most played first", () => {
    const history = memoryStore();
    for (let i = 1; i <= 7; i++) {
      for (let play = 0; play < i; play++) history.record(entry(`Song ${i}`, { author: `Artist ${i}`, requesterId: `${i}`, source: `s${i}` }));
    }
    const { tracks, artists, requesters, sources } = history.stats(0, GUILD);
    expect(tracks.map((track) => track.title)).toEqual(["Song 7", "Song 6", "Song 5", "Song 4", "Song 3"]);
    for (const list of [tracks, artists, requesters, sources]) expect(list.map((item) => item.plays)).toEqual([7, 6, 5, 4, 3]);
  });
});

describe("top tracks", () => {
  test("a track is its link: a renamed one counts once, and tracks without a link go by title and author", () => {
    const history = memoryStore();
    history.record(entry("Old name", { uri: "https://x.test/a" }));
    history.record(entry("New name", { uri: "https://x.test/a" }));
    history.record(entry("Radio", { uri: null, source: null }));
    history.record(entry("Radio", { uri: null, source: null, author: "Someone else" }));
    const { tracks, sources } = history.stats(0, GUILD);
    expect(tracks).toHaveLength(3);
    expect(tracks[0]).toMatchObject({ uri: "https://x.test/a", plays: 2 });
    expect(tracks.filter((track) => track.title === "Radio").map((track) => [track.uri, track.plays])).toEqual([[null, 1], [null, 1]]);
    expect(sources).toEqual([{ source: "youtube", plays: 2 }]);
  });
});

describe("playedEntry", () => {
  function track(info: Partial<Track["info"]>, extra: Pick<Track, "requester"> = {}): Track {
    return {
      encoded: "enc",
      info: { identifier: "id", title: "Title", author: "Author", duration: 1000, artworkUrl: null, uri: "https://x.test/a", sourceName: "youtube", isSeekable: true, isStream: false, isrc: null, ...info },
      pluginInfo: {},
      ...extra,
    };
  }

  test("takes the track info and the Discord user who requested it", () => {
    expect(playedEntry(GUILD, track({}, { requester: { id: "444444444444444444", username: "u" } }), 5)).toEqual({
      guildId: GUILD,
      title: "Title",
      author: "Author",
      uri: "https://x.test/a",
      source: "youtube",
      durationMs: 1000,
      requesterId: "444444444444444444",
      autoplay: false,
      playedAt: 5,
    });
  });

  test("an autoplay track has no requester and is flagged", () => {
    const autoplayed = track({}, { requester: { id: "444444444444444444" } });
    autoplayed.userData = Object.assign({}, autoplayed.userData, { autoplay: true });
    const played = playedEntry(GUILD, autoplayed, 5);
    expect(played).toMatchObject({ requesterId: null, autoplay: true });
  });

  test("a stream has no duration and an empty uri is null", () => {
    expect(playedEntry(GUILD, track({ isStream: true, duration: Number.MAX_SAFE_INTEGER, uri: "" }), 5)).toMatchObject({ durationMs: 0, uri: null });
  });
});
