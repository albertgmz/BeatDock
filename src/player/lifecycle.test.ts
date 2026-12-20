import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import { PlayerLifecycle } from "./lifecycle.ts";

beforeEach(() => {
  jest.useFakeTimers();
});

afterEach(() => {
  jest.useRealTimers();
});

function setup(): { lifecycle: PlayerLifecycle; updated: string[] } {
  const updated: string[] = [];
  const lifecycle = new PlayerLifecycle((guildId) => {
    updated.push(guildId);
    return Promise.resolve();
  });
  return { lifecycle, updated };
}

describe("player updates", () => {
  test("runs the injected update after the delay", () => {
    const { lifecycle, updated } = setup();
    lifecycle.schedulePlayerUpdate("g1", 100);
    jest.advanceTimersByTime(99);
    expect(updated).toEqual([]);
    jest.advanceTimersByTime(1);
    expect(updated).toEqual(["g1"]);
  });

  test("defaults to a 500 ms delay", () => {
    const { lifecycle, updated } = setup();
    lifecycle.schedulePlayerUpdate("g1");
    jest.advanceTimersByTime(499);
    expect(updated).toEqual([]);
    jest.advanceTimersByTime(1);
    expect(updated).toEqual(["g1"]);
  });

  test("a new schedule replaces the pending one for the same guild", () => {
    const { lifecycle, updated } = setup();
    lifecycle.schedulePlayerUpdate("g1", 100);
    lifecycle.schedulePlayerUpdate("g1", 300);
    lifecycle.schedulePlayerUpdate("g2", 100);
    jest.advanceTimersByTime(1000);
    expect(updated).toEqual(["g2", "g1"]);
  });

  // An unhandled rejection here would fail the test run.
  test("a failing update is swallowed", async () => {
    let calls = 0;
    const lifecycle = new PlayerLifecycle(() => {
      calls++;
      return Promise.reject(new Error("message gone"));
    });
    lifecycle.schedulePlayerUpdate("g1", 0);
    jest.advanceTimersByTime(0);
    jest.useRealTimers();
    await Bun.sleep(1);
    expect(calls).toBe(1);
  });
});

describe("queue-end timeouts", () => {
  test("fires the callback once after the delay", () => {
    const { lifecycle } = setup();
    let fired = 0;
    lifecycle.scheduleQueueEnd("g1", 1000, () => fired++);
    jest.advanceTimersByTime(1000);
    jest.advanceTimersByTime(5000);
    expect(fired).toBe(1);
  });

  test("clearQueueEnd cancels the pending timeout", () => {
    const { lifecycle } = setup();
    let fired = 0;
    lifecycle.scheduleQueueEnd("g1", 1000, () => fired++);
    lifecycle.clearQueueEnd("g1");
    jest.advanceTimersByTime(2000);
    expect(fired).toBe(0);
  });

  test("a new timeout replaces the pending one", () => {
    const { lifecycle } = setup();
    const fired: string[] = [];
    lifecycle.scheduleQueueEnd("g1", 1000, () => fired.push("first"));
    lifecycle.scheduleQueueEnd("g1", 1000, () => fired.push("second"));
    jest.advanceTimersByTime(2000);
    expect(fired).toEqual(["second"]);
  });
});

describe("clearing", () => {
  test("clearGuild cancels both timers for that guild only", () => {
    const { lifecycle, updated } = setup();
    let fired = 0;
    lifecycle.scheduleQueueEnd("g1", 100, () => fired++);
    lifecycle.schedulePlayerUpdate("g1", 100);
    lifecycle.schedulePlayerUpdate("g2", 100);
    lifecycle.clearGuild("g1");
    jest.advanceTimersByTime(1000);
    expect(fired).toBe(0);
    expect(updated).toEqual(["g2"]);
  });

  test("clearAll cancels every timer", () => {
    const { lifecycle, updated } = setup();
    let fired = 0;
    lifecycle.scheduleQueueEnd("g1", 100, () => fired++);
    lifecycle.schedulePlayerUpdate("g2", 100);
    lifecycle.clearAll();
    expect(jest.getTimerCount()).toBe(0);
    jest.advanceTimersByTime(1000);
    expect(fired).toBe(0);
    expect(updated).toEqual([]);
  });
});
