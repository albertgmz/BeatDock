import { expect, test } from "bun:test";
import { presenceText } from "./presence.ts";
import { translator } from "./text.ts";

test("presence text follows the number of guilds playing", () => {
  const t = translator("en");
  expect(presenceText(t, 0)).toBeUndefined();
  expect(presenceText(t, 1)).toBe("🎵 music");
  expect(presenceText(t, 3)).toBe("🎵 music in 3 server(s)");
});
