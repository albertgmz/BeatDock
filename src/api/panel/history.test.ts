import { expect, test } from "bun:test";
import { agoText, thumbnailUrl } from "./history.js";

test("finds the picture of a YouTube video from its link", () => {
  const picture = "https://i.ytimg.com/vi/dQw4w9WgXcQ/mqdefault.jpg";
  for (const uri of ["https://www.youtube.com/watch?v=dQw4w9WgXcQ", "https://music.youtube.com/watch?v=dQw4w9WgXcQ", "https://youtu.be/dQw4w9WgXcQ"]) {
    expect(thumbnailUrl(uri)).toBe(picture);
  }
});

test("has no picture for other links and for ids that are not one", () => {
  for (const uri of [null, "x", "https://soundcloud.com/a/b", "https://evil.test/watch?v=dQw4w9WgXcQ", "https://youtu.be/../x", "https://www.youtube.com/watch?v=dQw4w9WgXcQ%2F"]) {
    expect(thumbnailUrl(uri)).toBeNull();
  }
});

test("says how long ago in the largest whole unit", () => {
  const now = 1_000_000_000_000;
  const ago = (ms: number): string => agoText(now - ms, now, "en");
  expect(ago(20_000)).toBe("now");
  expect(ago(-5000)).toBe("now");
  expect(ago(5 * 60_000)).toBe("5 minutes ago");
  expect(ago(119 * 60_000)).toBe("1 hour ago");
  expect(ago(49 * 3_600_000)).toBe("2 days ago");
});
