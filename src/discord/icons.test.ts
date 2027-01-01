import { afterEach, expect, spyOn, test } from "bun:test";
import { logger } from "../logger.ts";
import { type EmojiStore, forgetIcons, icon, loadIcons } from "./icons.ts";

afterEach(forgetIcons);

// The bot's emojis as Discord keeps them: `existing` are already uploaded, and after `limit` uploads it refuses.
function store(existing: string[], limit = Infinity) {
  const created: { name: string; attachment: Buffer }[] = [];
  const emojis: EmojiStore = {
    fetch: () => Promise.resolve(new Map(existing.map((name) => [`old-${name}`, { id: `old-${name}`, name }]))),
    create: (options) => {
      if (created.length >= limit) return Promise.reject(new Error("Maximum number of emojis reached"));
      created.push(options);
      return Promise.resolve({ id: `new-${options.name}`, name: options.name });
    },
  };
  return { emojis, created };
}

test("uploads only the missing icons, as PNG files Discord accepts", async () => {
  const { emojis, created } = store(["beatdock2_back", "someone_elses"]);
  await loadIcons(emojis);

  expect(icon("back")).toEqual({ id: "old-beatdock2_back", name: "beatdock2_back" });
  expect(icon("skip")).toEqual({ id: "new-beatdock2_skip", name: "beatdock2_skip" });
  expect(created).toHaveLength(14);
  for (const { attachment } of created) {
    expect(attachment.subarray(1, 4).toString()).toBe("PNG");
    expect(attachment.length).toBeLessThan(256_000);
  }
});

test("keeps normal emojis for the icons Discord refuses", async () => {
  const warn = spyOn(logger, "warn").mockImplementation(() => undefined);
  await loadIcons(store([], 1).emojis);

  expect(icon("back")).toEqual({ id: "new-beatdock2_back", name: "beatdock2_back" });
  expect(icon("skip")).toBe("⏭️");
  expect(warn).toHaveBeenCalledTimes(1);
  warn.mockRestore();
});
