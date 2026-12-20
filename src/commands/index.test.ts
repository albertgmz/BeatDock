import { expect, test } from "bun:test";
import { commands } from "./index.ts";

test("command names are unique", () => {
  const names = commands.map((command) => command.data.name);
  expect(new Set(names).size).toBe(names.length);
});
