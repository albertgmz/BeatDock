import { expect, test } from "bun:test";
import { chooseChannel } from "./play.js";

const channel = (id: string, joinable = true) => ({ id, name: id, listeners: 0, full: false, joinable });

test("keeps the chosen channel while it can be joined, and takes the first usable one otherwise", () => {
  const channels = [channel("1", false), channel("2"), channel("3")];
  expect(chooseChannel(channels, "3")).toBe("3");
  expect(chooseChannel(channels, "1")).toBe("2");
  expect(chooseChannel(channels, undefined)).toBe("2");
  expect(chooseChannel([channel("1", false)], "1")).toBe("");
});
