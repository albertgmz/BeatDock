import { describe, expect, test } from "bun:test";
import { formatRoute, parseRoute, viewForServer } from "./route.js";

describe("the address", () => {
  test("keeps the view and the server", () => {
    for (const view of ["home", "room", "queue", "stats", "totals", "history"] as const) {
      expect(parseRoute(formatRoute({ view, guildId: "123" }))).toEqual({ view, guildId: "123" });
      expect(parseRoute(formatRoute({ view, guildId: null }))).toEqual({ view, guildId: null });
    }
  });

  test("starts in Home, and refuses what it does not know", () => {
    expect(parseRoute("")).toEqual({ view: "home", guildId: null });
    for (const hash of ["#panel", "#room/", "#room/12/34", "#room/<b>", "#toString"]) expect(parseRoute(hash)).toBeNull();
  });

  test("the links of the former Live view open Home, and those of a server still open it", () => {
    expect(parseRoute("#live")).toEqual({ view: "home", guildId: null });
    expect(parseRoute("#live/123")).toEqual({ view: "home", guildId: "123" });
    expect(parseRoute("#room/123")).toEqual({ view: "room", guildId: "123" });
  });

  test("a server opens in the current view, unless that view is about all of them", () => {
    expect(viewForServer("home")).toBe("room");
    expect(viewForServer("totals")).toBe("stats");
    expect(viewForServer("history")).toBe("history");
  });
});
