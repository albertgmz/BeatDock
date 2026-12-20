import { describe, expect, test } from "bun:test";
import { testTrack } from "../testing/lavalinkHarness.ts";
import { SEARCH_SESSION_MAX_AGE_MS, SearchSessions, searchPage } from "./searchSessions.ts";

const tracks = Array.from({ length: 12 }, (_, i) => testTrack(`Song ${i}`));

function sessionData(guildId = "g1", userId = "u1") {
  return { userId, guildId, query: "song", tracks, voiceChannelId: "v1", textChannelId: "t1" };
}

function clock(start = 1_000_000) {
  const time = { now: start };
  return { time, now: () => time.now };
}

describe("SearchSessions", () => {
  test("a new session starts on page 1 and can be read back by id", () => {
    const sessions = new SearchSessions();
    const session = sessions.create(sessionData());
    expect(session.currentPage).toBe(1);
    expect(sessions.get(session.id)).toBe(session);
  });

  test("ids are unique and fit in a customId next to the longest action", () => {
    const sessions = new SearchSessions();
    const a = sessions.create(sessionData()).id;
    const b = sessions.create(sessionData()).id;
    expect(a).not.toBe(b);
    expect(a).not.toContain(":");
    expect(`search:cancel:${a}`.length).toBeLessThanOrEqual(100);
  });

  test("an unknown id is undefined", () => {
    expect(new SearchSessions().get("nope")).toBeUndefined();
  });

  test("a session lives 30 minutes, as in 2.x, then expires", () => {
    const { time, now } = clock();
    const sessions = new SearchSessions(now);
    const session = sessions.create(sessionData());
    time.now += SEARCH_SESSION_MAX_AGE_MS;
    expect(SEARCH_SESSION_MAX_AGE_MS).toBe(30 * 60 * 1000);
    expect(sessions.get(session.id)).toBe(session);
    time.now += 1;
    expect(sessions.get(session.id)).toBeUndefined();
  });

  test("expired sessions are dropped when a new one is created", () => {
    const { time, now } = clock();
    const sessions = new SearchSessions(now);
    sessions.create(sessionData());
    sessions.create(sessionData());
    time.now += SEARCH_SESSION_MAX_AGE_MS + 1;
    sessions.create(sessionData());
    expect(sessions.size).toBe(1);
  });

  test("delete removes one session", () => {
    const sessions = new SearchSessions();
    const session = sessions.create(sessionData());
    sessions.delete(session.id);
    expect(sessions.get(session.id)).toBeUndefined();
  });

  test("clearGuild removes only that guild's sessions", () => {
    const sessions = new SearchSessions();
    const gone = sessions.create(sessionData("g1"));
    const kept = sessions.create(sessionData("g2"));
    sessions.clearGuild("g1");
    expect(sessions.get(gone.id)).toBeUndefined();
    expect(sessions.get(kept.id)).toBe(kept);
  });
});

describe("searchPage", () => {
  test("pages hold five tracks, as in 2.x", () => {
    const session = new SearchSessions().create(sessionData());
    const page = searchPage(session);
    expect(page.items.map((t) => t.info.title)).toEqual(["Song 0", "Song 1", "Song 2", "Song 3", "Song 4"]);
    expect(page).toMatchObject({ currentPage: 1, totalPages: 3, totalItems: 12, hasNext: true, hasPrevious: false, startIndex: 0 });
  });

  test("moves by the given number of pages and remembers the page", () => {
    const session = new SearchSessions().create(sessionData());
    expect(searchPage(session, 1)).toMatchObject({ currentPage: 2, startIndex: 5, hasPrevious: true });
    expect(session.currentPage).toBe(2);
    expect(searchPage(session, 1).items.map((t) => t.info.title)).toEqual(["Song 10", "Song 11"]);
  });

  test("stays inside the first and last page", () => {
    const session = new SearchSessions().create(sessionData());
    expect(searchPage(session, -1).currentPage).toBe(1);
    searchPage(session, 2);
    expect(searchPage(session, 1)).toMatchObject({ currentPage: 3, hasNext: false });
  });
});
