import { describe, expect, test } from "bun:test";
import { parseLive } from "./live.js";
import { factsOf, peopleText, timeLeft } from "./room.js";
import { parseTrack, type TrackView } from "./shared.js";

const t = (key: string, ...args: (string | number)[]): string => [key, ...args].join(" ");

const track = (overrides: Record<string, unknown> = {}): TrackView => {
  const parsed = parseTrack({ title: "One", author: "Artist", uri: "https://youtu.be/a", source: "youtube", durationMs: 60_000, requesterId: "1", ...overrides });
  if (!parsed) throw new Error("not a track");
  return parsed;
};

function roomOf(overrides: { track?: TrackView; channelName?: string | null; player?: Record<string, unknown> } = {}) {
  const channelName = overrides.channelName === undefined ? "Lounge" : overrides.channelName;
  const listeners = [{ id: "1", name: "Marta", deaf: false }, { id: "2", name: "Leo", deaf: true }];
  const player = { volume: 70, loop: "queue", positionMs: 10_000, track: overrides.track ?? track(), ...overrides.player };
  const room = parseLive({ rooms: [{ guildId: "10", guildName: "Server", channelName, player, listeners }] })?.[0];
  if (!room) throw new Error("not a room");
  return room;
}

describe("peopleText", () => {
  test("says how many listen, and where", () => {
    expect(peopleText(roomOf(), t)).toBe("PANEL_LISTENING_IN 1 Lounge");
    expect(peopleText(roomOf({ channelName: null }), t)).toBe("PANEL_LISTENING_COUNT 1");
  });

  test("says that the bot waits for someone to join, and where", () => {
    expect(peopleText(roomOf({ player: { waiting: true } }), t)).toBe("PANEL_WAITING_IN Lounge");
  });
});

describe("factsOf", () => {
  const facts = (room = roomOf(), queue: TrackView[] = []) =>
    Object.fromEntries(factsOf({ player: room.player, room, queue, elapsedMs: 0 }, t).map(({ label, value }) => [label, value]));

  test("says in words what plays and how", () => {
    expect(facts(roomOf(), [track(), track({ durationMs: 30_000 })])).toEqual({
      PANEL_FACT_SOURCE: "YouTube",
      PANEL_FACT_LENGTH: "1:00",
      PANEL_FACT_REQUESTER: "Marta",
      PANEL_FACT_POSITION: "PANEL_FACT_POSITION_OF 1 3",
      PANEL_FACT_LEFT: "2:20",
      PANEL_VOLUME_LABEL: "PANEL_VOLUME_VALUE 70",
      PANEL_FACT_LOOP: "PANEL_LOOP_QUEUE",
      PANEL_HISTORY_AUTOPLAY: "PANEL_OFF",
    });
  });

  test("leaves out a requester it cannot name, and names autoplay when it chose the track", () => {
    expect(facts(roomOf({ track: track({ requesterId: "9" }) }))).not.toHaveProperty("PANEL_FACT_REQUESTER");
    const own = roomOf({ track: track({ requesterId: null }), player: { autoplay: true } });
    expect(facts(own)).toMatchObject({ PANEL_FACT_REQUESTER: "PANEL_HISTORY_AUTOPLAY", PANEL_HISTORY_AUTOPLAY: "PANEL_ON" });
  });

  test("only an http link leads to the original", () => {
    const [source] = factsOf({ player: roomOf().player, room: undefined, queue: [], elapsedMs: 0 }, t);
    expect(source?.url).toBe("https://youtu.be/a");
    const player = roomOf({ track: track({ uri: "javascript:alert(1)" }) }).player;
    expect(factsOf({ player, room: undefined, queue: [], elapsedMs: 0 }, t)[0]?.url).toBeNull();
  });
});

test("a live stream has no time left, wherever it is in the queue", () => {
  expect(timeLeft(roomOf().player, [track()], 0)).toBe(110_000);
  expect(timeLeft(roomOf().player, [track({ isStream: true })], 0)).toBeNull();
  expect(timeLeft(roomOf({ track: track({ isStream: true }) }).player, [], 0)).toBeNull();
});
