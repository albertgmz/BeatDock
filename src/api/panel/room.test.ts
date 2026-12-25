import { expect, test } from "bun:test";
import { parseLive } from "./live.js";
import { peopleText } from "./room.js";

const t = (key: string, ...args: (string | number)[]): string => [key, ...args].join(" ");

function roomOf(overrides: { requesterId?: string; channelName?: string | null; waiting?: boolean }) {
  const track = { title: "One", author: "Artist", requesterId: overrides.requesterId ?? null };
  const channelName = overrides.channelName === undefined ? "Lounge" : overrides.channelName;
  const listeners = [{ id: "1", name: "Marta", deaf: false }, { id: "2", name: "Leo", deaf: true }];
  const room = parseLive({ rooms: [{ guildId: "10", guildName: "Server", channelName, player: { track, waiting: overrides.waiting }, listeners }] })?.[0];
  if (!room) throw new Error("not a room");
  return room;
}

test("says how many listen, where, and who asked for the track", () => {
  expect(peopleText(roomOf({ requesterId: "1" }), t)).toBe("PANEL_LISTENING_IN 1 Lounge. PANEL_REQUESTED_BY Marta.");
});

test("leaves out a requester who is not in the channel, and a channel the bot does not know", () => {
  expect(peopleText(roomOf({ requesterId: "9" }), t)).toBe("PANEL_LISTENING_IN 1 Lounge.");
  expect(peopleText(roomOf({ channelName: null }), t)).toBe("PANEL_LISTENING_COUNT 1.");
});

test("says that the bot waits for someone to join, and where", () => {
  expect(peopleText(roomOf({ requesterId: "9", waiting: true }), t)).toBe("PANEL_WAITING_IN Lounge.");
});
