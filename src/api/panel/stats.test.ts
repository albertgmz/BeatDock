import { afterEach, describe, expect, test } from "bun:test";
import { createStatsCache, parseStats, playsByDay, playsByHour, type StatsView } from "./stats.js";

const zone = process.env.TZ;
afterEach(() => {
  process.env.TZ = zone ?? "Etc/UTC";
});

const EMPTY = { since: 0, plays: 0, durationMs: 0, tracks: [], artists: [], requesters: [], sources: [], hours: [] };

describe("parseStats", () => {
  test("reads the numbers and the lists", () => {
    const stats = parseStats({
      ...EMPTY,
      plays: 3,
      durationMs: 9000,
      tracks: [{ title: "One", author: "A", uri: null, plays: 2 }],
      requesters: [{ id: "1", name: null, avatarUrl: "javascript:alert(1)", plays: 1 }],
      hours: [{ start: 5, plays: 3 }],
    });
    expect(stats).toMatchObject({ plays: 3, durationMs: 9000, hours: [{ start: 5, plays: 3 }] });
    expect(stats?.tracks).toEqual([{ title: "One", author: "A", uri: null, plays: 2 }]);
    expect(stats?.requesters).toEqual([{ id: "1", name: null, avatarUrl: null, plays: 1 }]);
  });

  test("refuses another shape, and leaves out broken rows", () => {
    expect(parseStats(null)).toBeNull();
    expect(parseStats({ plays: "many" })).toBeNull();
    expect(parseStats({ ...EMPTY, tracks: [null, { plays: 1 }], sources: "none", hours: [{ plays: 4 }] })).toMatchObject({ tracks: [], sources: [], hours: [] });
  });
});

describe("hours in the reader's own zone", () => {
  // 23:00 UTC on the 24th is 08:00 on the 25th in Tokyo and 18:00 on the 24th in New York.
  const hours = [{ start: Date.UTC(2026, 11, 24, 23), plays: 4 }];
  const now = Date.UTC(2026, 11, 25, 3);

  test("fall on the local day and hour", () => {
    process.env.TZ = "Asia/Tokyo";
    expect(playsByDay(hours, now).at(-1)?.plays).toBe(4);
    expect(playsByHour(hours)[8]).toBe(4);
    process.env.TZ = "America/New_York";
    expect(playsByDay(hours, now).at(-1)?.plays).toBe(4);
    expect(playsByHour(hours)[18]).toBe(4);
    process.env.TZ = "Etc/UTC";
    expect(playsByDay(hours, now).at(-1)?.plays).toBe(0);
    expect(playsByDay(hours, now).at(-2)?.plays).toBe(4);
  });

  test("make thirty days up to today, also across a clock change", () => {
    process.env.TZ = "Europe/Madrid";
    const days = playsByDay([], new Date(2026, 10, 5, 12).getTime());
    expect(days).toHaveLength(30);
    expect(days.map((day) => new Date(day.start).getHours()).every((hour) => hour === 0)).toBe(true);
    expect(new Set(days.map((day) => new Date(day.start).toDateString())).size).toBe(30);
  });

  test("add up entries of the same hour on different days", () => {
    process.env.TZ = "Etc/UTC";
    const twice = [...hours, { start: Date.UTC(2026, 11, 20, 23), plays: 2 }];
    expect(playsByHour(twice)).toHaveLength(24);
    expect(playsByHour(twice)[23]).toBe(6);
  });
});

describe("createStatsCache", () => {
  function setup() {
    const asked: { key: string; answer: (stats: StatsView | null) => void }[] = [];
    let changes = 0;
    const cache = createStatsCache((key) => new Promise((answer) => asked.push({ key, answer })), () => changes++);
    return { cache, asked, changes: () => changes };
  }
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  test("asks at most once a minute for the same servers", async () => {
    const { cache, asked, changes } = setup();
    expect(cache.want("all", 0)).toBeUndefined();
    cache.want("all", 10);
    expect(asked).toHaveLength(1);
    asked[0]?.answer(EMPTY);
    await settle();
    expect(changes()).toBe(1);
    expect(cache.want("all", 59_999)?.stats).toEqual(EMPTY);
    expect(asked).toHaveLength(1);
    cache.want("all", 60_000);
    cache.want("123", 60_000);
    expect(asked.map(({ key }) => key)).toEqual(["all", "all", "123"]);
  });

  test("a failure keeps what was known, and is not asked again at once", async () => {
    const { cache, asked } = setup();
    cache.want("all", 0);
    asked[0]?.answer(EMPTY);
    await settle();
    cache.want("all", 60_000);
    asked[1]?.answer(null);
    await settle();
    expect(cache.want("all", 60_001)).toEqual({ stats: EMPTY });
    expect(asked).toHaveLength(2);
  });

  test("an answer that comes after clear() is dropped", async () => {
    const { cache, asked, changes } = setup();
    cache.want("all", 0);
    cache.clear();
    asked[0]?.answer(EMPTY);
    await settle();
    expect(changes()).toBe(0);
    expect(cache.want("all", 1)).toBeUndefined();
  });
});
