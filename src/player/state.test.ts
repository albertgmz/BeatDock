import { describe, expect, test } from "bun:test";
import { PlayerState } from "./state.ts";

describe("PlayerState autoplay", () => {
  test("is off for an unknown guild", () => {
    expect(new PlayerState(true).isAutoplay("g1")).toBe(false);
  });

  test("the first track start applies the configured default", () => {
    const on = new PlayerState(true);
    on.trackStarted("g1");
    expect(on.isAutoplay("g1")).toBe(true);

    const off = new PlayerState(false);
    off.trackStarted("g1");
    expect(off.isAutoplay("g1")).toBe(false);
  });

  test("a later track start keeps the guild's explicit choice", () => {
    const state = new PlayerState(true);
    state.trackStarted("g1");
    state.setAutoplay("g1", false);
    state.trackStarted("g1");
    expect(state.isAutoplay("g1")).toBe(false);
  });

  test("resetAutoplay makes the next track start apply the default again", () => {
    const state = new PlayerState(true);
    state.setAutoplay("g1", false);
    state.resetAutoplay("g1");
    expect(state.isAutoplay("g1")).toBe(false);
    state.trackStarted("g1");
    expect(state.isAutoplay("g1")).toBe(true);
  });
});

describe("PlayerState active players", () => {
  test("counts each guild with a started track once", () => {
    const state = new PlayerState(false);
    expect(state.activeCount).toBe(0);
    state.trackStarted("g1");
    state.trackStarted("g1");
    state.trackStarted("g2");
    expect(state.activeCount).toBe(2);
  });

  test("forgetGuild drops the guild's autoplay and active entry", () => {
    const state = new PlayerState(true);
    state.trackStarted("g1");
    state.trackStarted("g2");
    state.forgetGuild("g1");
    expect(state.activeCount).toBe(1);
    expect(state.isAutoplay("g1")).toBe(false);
    expect(state.isAutoplay("g2")).toBe(true);
  });
});
