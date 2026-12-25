import { describe, expect, test } from "bun:test";
import { formatRoute, parseRoute } from "./route.js";

describe("the address", () => {
  test("keeps the view and the server", () => {
    for (const view of ["live", "room", "queue", "history"] as const) {
      expect(parseRoute(formatRoute({ view, guildId: "123" }))).toEqual({ view, guildId: "123" });
      expect(parseRoute(formatRoute({ view, guildId: null }))).toEqual({ view, guildId: null });
    }
  });

  test("starts in Live, and refuses what it does not know", () => {
    expect(parseRoute("")).toEqual({ view: "live", guildId: null });
    for (const hash of ["#panel", "#room/", "#room/12/34", "#room/<b>", "#toString"]) expect(parseRoute(hash)).toBeNull();
  });
});
