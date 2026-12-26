import { describe, expect, test } from "bun:test";
import { fillTemplate, parsePlayer, type PlayerView, progressOf } from "./shared.js";

const TRACK = { title: "One", author: "A", uri: null, source: null, durationMs: 60_000, isStream: false, requesterId: null, artworkUrl: null };

function player(overrides: Record<string, unknown> = {}): PlayerView {
  const view = parsePlayer({ player: { playing: true, paused: false, positionMs: 10_000, track: TRACK, ...overrides } });
  if (!view) throw new Error("not a player");
  return view;
}

describe("progressOf", () => {
  test("a playing track moves with the time since it was fetched, up to its end", () => {
    expect(progressOf(player(), 5000)).toEqual({ position: 15_000, duration: 60_000 });
    expect(progressOf(player(), 90_000)).toEqual({ position: 60_000, duration: 60_000 });
  });

  test("a paused track stays where it is", () => {
    expect(progressOf(player({ paused: true }), 5000)).toEqual({ position: 10_000, duration: 60_000 });
  });

  test("a track waiting for someone to join stays where it is", () => {
    expect(progressOf(player({ waiting: true }), 5000)).toEqual({ position: 10_000, duration: 60_000 });
  });

  test("a live stream, an unknown duration and no track have no progress", () => {
    expect(progressOf(player({ track: { ...TRACK, isStream: true } }), 0)).toBeNull();
    expect(progressOf(player({ track: { ...TRACK, durationMs: 0 } }), 0)).toBeNull();
    expect(progressOf(player({ track: null }), 0)).toBeNull();
  });
});

describe("fillTemplate", () => {
  test("puts each value in as it is, whatever it looks like", () => {
    expect(fillTemplate("{0} is playing in {1}", ["$$$ $& {1}", "Lounge"])).toBe("$$$ $& {1} is playing in Lounge");
    expect(fillTemplate("{0} of {1}", [3])).toBe("3 of {1}");
  });
});
