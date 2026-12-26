import { describe, expect, test } from "bun:test";
import { lineOf, moodOf } from "./home.js";
import { parseLive, type Room } from "./live.js";

const t = (key: string, ...args: (string | number)[]): string => [key, ...args].join(" ").replace(/[\u2068\u2069]/g, "");

function room(overrides: Record<string, unknown> = {}, channelName: string | null = "Lounge"): Room {
  const player = { playing: true, paused: false, track: { title: "One", author: "A" }, ...overrides };
  const parsed = parseLive({ rooms: [{ guildId: "1", guildName: "Server", channelName, player, listeners: [] }] })?.[0];
  if (!parsed) throw new Error("not a room");
  return parsed;
}

const [playing, paused, waiting] = [room(), room({ paused: true }), room({ waiting: true })];

describe("the mascot", () => {
  test("moves with music, sleeps with none, and stays awake in between", () => {
    expect(moodOf([paused, playing])).toBe("music");
    expect(moodOf([])).toBe("sleep");
    expect(moodOf([paused, waiting])).toBe("awake");
    expect(moodOf(null)).toBe("awake");
  });

  test("says what plays, and where", () => {
    expect(lineOf([paused, playing], t)).toBe("PANEL_HOME_PLAYING One Server");
    expect(lineOf([playing, playing, waiting], t)).toBe("PANEL_HOME_PLAYING_MANY 2");
  });

  test("says when it waits, is paused, has nothing to play or does not know yet", () => {
    expect(lineOf([paused, waiting], t)).toBe("PANEL_WAITING_IN Lounge");
    expect(lineOf([room({ waiting: true }, null)], t)).toBe("PANEL_WAITING_IN Server");
    expect(lineOf([paused], t)).toBe("PANEL_HOME_PAUSED Server");
    expect(lineOf([], t)).toBe("PANEL_HOME_QUIET");
    expect(lineOf(null, t)).toBe("PANEL_LOADING");
  });
});
