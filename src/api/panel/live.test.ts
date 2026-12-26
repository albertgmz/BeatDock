import { describe, expect, test } from "bun:test";
import { createFeed, hearing, parseLive, roomLabel } from "./live.js";

const TRACK = { title: "One", author: "Artist", durationMs: 60_000, isStream: false, artworkUrl: "https://img.example/a.png" };
const PLAYER = { voiceChannelId: "20", playing: true, paused: false, volume: 80, loop: "off", positionMs: 0, queueLength: 0, track: TRACK };
const ANA = { id: "1", name: "Ana", avatarUrl: "https://cdn.example/1.webp", deaf: false };
const LEO = { id: "2", name: "Leo", avatarUrl: "https://cdn.example/2.webp", deaf: true };
const ROOM = { guildId: "10", guildName: "Server", channelId: "20", channelName: "Music", player: PLAYER, listeners: [ANA, LEO] };

const t = (key: string, ...args: (string | number)[]): string => [key, ...args].join(" ");
const roomOf = (overrides: Record<string, unknown> = {}) => {
  const room = parseLive({ rooms: [{ ...ROOM, ...overrides }] })?.[0];
  if (!room) throw new Error("not a room");
  return room;
};

describe("parseLive", () => {
  test("reads the rooms with their player and listeners", () => {
    const room = roomOf();
    expect(room).toMatchObject({ guildId: "10", guildName: "Server", channelName: "Music", listeners: [ANA, LEO] });
    expect(room.player.track?.title).toBe("One");
  });

  test("an answer that is not a list of rooms is refused", () => {
    expect(parseLive(null)).toBeNull();
    expect(parseLive({ rooms: "none" })).toBeNull();
  });

  test("a room or listener with missing fields is left out", () => {
    expect(parseLive({ rooms: [{ guildId: "1" }, { ...ROOM, player: null }, { ...ROOM, player: { ...PLAYER, track: null } }] })).toEqual([]);
    expect(roomOf({ listeners: [{ id: "3" }, null, ANA] }).listeners).toEqual([ANA]);
    expect(roomOf({ channelName: null, listeners: undefined })).toMatchObject({ channelName: null, listeners: [] });
  });

  test("an avatar that is not an https image is dropped", () => {
    expect(roomOf({ listeners: [{ ...ANA, avatarUrl: "javascript:alert(1)" }] }).listeners[0]?.avatarUrl).toBeNull();
  });
});

test("deafened people do not count as listening", () => {
  expect(hearing(roomOf()).map((person) => person.name)).toEqual(["Ana"]);
});

describe("roomLabel", () => {
  test("names the place, the track, how many listen and what the button does", () => {
    expect(roomLabel(roomOf(), t)).toBe("Server, Music: One, Artist. PANEL_LISTENING_COUNT 1. PANEL_ROOM_OPEN");
  });

  test("says that the bot waits for someone to join", () => {
    expect(roomLabel(roomOf({ player: { ...PLAYER, waiting: true } }), t)).toContain(". PANEL_WAITING. ");
  });

  test("says when the room is paused or a live stream", () => {
    expect(roomLabel(roomOf({ player: { ...PLAYER, paused: true } }), t)).toContain(". PANEL_PAUSED. ");
    expect(roomLabel(roomOf({ player: { ...PLAYER, track: { ...TRACK, isStream: true } } }), t)).toContain(". PANEL_LIVE. ");
  });
});

describe("createFeed", () => {
  function setup() {
    const requests: { signal: AbortSignal; answer: (value: string) => void }[] = [];
    const received: string[] = [];
    const feed = createFeed(
      (signal) => new Promise<string>((answer) => requests.push({ signal, answer })),
      (value) => received.push(value),
    );
    return { feed, requests, received };
  }

  test("never has two requests in flight, and asks again once answered", async () => {
    const { feed, requests, received } = setup();
    const first = feed.poll();
    await feed.poll();
    expect(requests).toHaveLength(1);
    requests[0]?.answer("a");
    await first;
    void feed.poll();
    expect(requests).toHaveLength(2);
    expect(received).toEqual(["a"]);
  });

  test("a cancelled request is aborted and its late answer never lands", async () => {
    const { feed, requests, received } = setup();
    const old = feed.poll();
    feed.cancel();
    expect(requests[0]?.signal.aborted).toBe(true);
    const fresh = feed.poll();
    requests[1]?.answer("new");
    await fresh;
    requests[0]?.answer("old");
    await old;
    expect(received).toEqual(["new"]);
  });
});
