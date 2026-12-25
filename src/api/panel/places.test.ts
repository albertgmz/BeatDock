import { describe, expect, test } from "bun:test";
import { channelState, noteOf, parsePlaces } from "./places.js";

const CHANNEL = { id: "20", name: "Lounge", listeners: 1, full: false, joinable: true, people: [{ id: "1", name: "Ana", avatarUrl: null, deaf: false }] };
const SERVER = { guildId: "10", guildName: "Server", iconUrl: null, members: 5, playerChannelId: null, channels: [CHANNEL] };

const placeOf = (overrides: Record<string, unknown> = {}) => {
  const place = parsePlaces({ servers: [{ ...SERVER, ...overrides }] })?.[0];
  if (!place) throw new Error("not a place");
  return place;
};

describe("parsePlaces", () => {
  test("reads the servers, their channels and the people in them", () => {
    expect(placeOf()).toMatchObject({ guildId: "10", guildName: "Server", members: 5, playerChannelId: null });
    expect(placeOf().channels).toEqual([CHANNEL]);
  });

  test("refuses another shape, and leaves out broken servers, channels and people", () => {
    expect(parsePlaces({ servers: null })).toBeNull();
    expect(parsePlaces({ servers: [null, { guildId: "1" }] })).toEqual([]);
    expect(placeOf({ channels: [{ id: 1 }, { ...CHANNEL, people: [null] }] }).channels).toEqual([{ ...CHANNEL, people: [] }]);
  });
});

describe("channelState", () => {
  const channel = (overrides: Record<string, unknown> = {}) => placeOf({ channels: [{ ...CHANNEL, ...overrides }] }).channels[0] ?? placeOf().channels[0]!;

  test("a channel is where the bot is, chosen, open, full or closed", () => {
    expect(channelState(placeOf({ playerChannelId: "20" }), channel({ joinable: false }), null)).toBe("bot");
    expect(channelState(placeOf(), channel(), "20")).toBe("chosen");
    expect(channelState(placeOf(), channel(), null)).toBe("open");
    expect(channelState(placeOf(), channel({ joinable: false, full: true }), null)).toBe("full");
    // With Move Members the bot gets into a full channel.
    expect(channelState(placeOf(), channel({ full: true }), null)).toBe("open");
    expect(channelState(placeOf(), channel({ joinable: false }), "20")).toBe("closed");
  });

  test("while the bot has a player elsewhere, no other channel is the one for the next song", () => {
    expect(channelState(placeOf({ playerChannelId: "99" }), channel(), "20")).toBe("open");
  });
});

describe("noteOf", () => {
  const t = (key: string, ...args: (string | number)[]): string => [key, ...args].join(" ");

  test("says why no other channel can be chosen, also when the bot's own is not in the list", () => {
    const channels = [CHANNEL, { ...CHANNEL, id: "21", name: "Other" }];
    expect(noteOf(placeOf({ channels }), t)).toBe("");
    expect(noteOf(placeOf({ channels, playerChannelId: "20" }), t)).toBe("PANEL_PLACE_STAYS Lounge");
    expect(noteOf(placeOf({ channels, playerChannelId: "99" }), t)).toBe("PANEL_PLACE_STAYS_ELSEWHERE");
  });
});
