import { describe, expect, test } from "bun:test";
import { CONSECUTIVE_FAILURE_LIMIT, endedOnFailure, FailureTracker } from "./failures.ts";

describe("FailureTracker", () => {
  test("notifies exactly once when the streak reaches the limit", () => {
    const tracker = new FailureTracker();
    const results = Array.from({ length: CONSECUTIVE_FAILURE_LIMIT + 4 }, () => tracker.recordFailure("g1"));
    const notifying = results.filter((r) => r.shouldNotify);
    expect(notifying).toHaveLength(1);
    expect(notifying[0]?.consecutive).toBe(CONSECUTIVE_FAILURE_LIMIT);
    expect(tracker.hasNotified("g1")).toBe(true);
  });

  test("stays quiet below the limit", () => {
    const tracker = new FailureTracker();
    for (let i = 0; i < CONSECUTIVE_FAILURE_LIMIT - 1; i++) {
      expect(tracker.recordFailure("g2").shouldNotify).toBe(false);
    }
    expect(tracker.hasNotified("g2")).toBe(false);
  });

  test("a success resets the streak and the notified flag", () => {
    const tracker = new FailureTracker();
    for (let i = 0; i < CONSECUTIVE_FAILURE_LIMIT; i++) tracker.recordFailure("g3");
    expect(tracker.hasNotified("g3")).toBe(true);
    tracker.recordSuccess("g3");
    expect(tracker.hasNotified("g3")).toBe(false);
    expect(tracker.recordFailure("g3").consecutive).toBe(1);
  });

  test("guilds are independent", () => {
    const tracker = new FailureTracker();
    for (let i = 0; i < CONSECUTIVE_FAILURE_LIMIT; i++) tracker.recordFailure("g4");
    expect(tracker.hasNotified("g4")).toBe(true);
    expect(tracker.hasNotified("g5")).toBe(false);
    expect(tracker.recordFailure("g5").consecutive).toBe(1);
  });

  test("clearGuild drops all state for a guild", () => {
    const tracker = new FailureTracker();
    for (let i = 0; i < CONSECUTIVE_FAILURE_LIMIT; i++) tracker.recordFailure("g6");
    tracker.clearGuild("g6");
    expect(tracker.hasNotified("g6")).toBe(false);
    expect(tracker.recordFailure("g6").consecutive).toBe(1);
  });
});

describe("endedOnFailure", () => {
  test("reads the payload, not the failure streak", () => {
    expect(endedOnFailure({ reason: "finished", type: "TrackEndEvent" })).toBe(false);
    expect(endedOnFailure({ reason: "stopped", type: "TrackEndEvent" })).toBe(false);
    expect(endedOnFailure({ reason: "replaced", type: "TrackEndEvent" })).toBe(false);
    expect(endedOnFailure({ reason: "loadFailed", type: "TrackEndEvent" })).toBe(true);
    expect(endedOnFailure({ type: "TrackStuckEvent" })).toBe(true);
    expect(endedOnFailure(undefined)).toBe(false);
  });
});
