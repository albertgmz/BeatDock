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

  test("keeps 50 tracks per guild by default, dropping the oldest", () => {
    const history = memoryStore();
    history.record(entry("other", { guildId: OTHER }));
    for (let i = 1; i <= 55; i++) history.record(entry(`Song ${i}`));
    expect(history.count(GUILD)).toBe(50);
    const titles = history.list(GUILD, { limit: 100, offset: 0 }).map((row) => row.title);
    expect(titles[0]).toBe("Song 55");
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
