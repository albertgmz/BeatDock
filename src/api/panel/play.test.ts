import { expect, test } from "bun:test";
import { chooseChannel } from "./play.js";

const channel = (id: string, joinable = true, listeners = 0) => ({ id, name: id, listeners, full: false, joinable });

test("keeps the chosen channel while it can be joined, and takes the first usable one otherwise", () => {
  const channels = [channel("1", false), channel("2"), channel("3")];
  expect(chooseChannel(channels, "3")?.id).toBe("3");
  expect(chooseChannel(channels, "1")?.id).toBe("2");
  expect(chooseChannel(channels, undefined)?.id).toBe("2");
  expect(chooseChannel([channel("1", false)], "1")).toBeUndefined();
});

test("without a choice, goes where the people are", () => {
  const channels = [channel("1"), channel("2", true, 2), channel("3", true, 5), channel("4", false, 9)];
  expect(chooseChannel(channels, undefined)?.id).toBe("3");
  expect(chooseChannel(channels, "1")?.id).toBe("1");
});
