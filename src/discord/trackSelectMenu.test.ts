import { expect, test } from "bun:test";
import { createTrackSelectMenu } from "./trackSelectMenu.ts";

const track = (title: string, author: string) => ({ info: { title, author } });

test("numbers options from startIndex and keeps labels plain, as in 2.x", () => {
  const menu = createTrackSelectMenu([track("A *b*", "X"), track("", "")], {
    customId: "search:select:s1",
    placeholder: "Pick",
    startIndex: 5,
  }).toJSON();
  expect(menu.custom_id).toBe("search:select:s1");
  expect(menu.placeholder).toBe("Pick");
  expect(menu.options).toEqual([
    { label: "6. A *b*", description: "X", value: "5", emoji: { name: "▶️", id: undefined, animated: false } },
    { label: "7. Unknown", description: "Unknown", value: "6", emoji: { name: "▶️", id: undefined, animated: false } },
  ]);
});

test("caps at 25 options and formats values", () => {
  const tracks = Array.from({ length: 30 }, (_, i) => track(`t${i}`, "a"));
  const menu = createTrackSelectMenu(tracks, { customId: "queue:select", placeholder: "p", valueFormatter: (i) => `${i}:2` }).toJSON();
  expect(menu.options).toHaveLength(25);
  expect(menu.options[24]?.value).toBe("24:2");
});
