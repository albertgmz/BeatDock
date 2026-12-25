import { describe, expect, test } from "bun:test";
import { decide, embedUrl, type Following, isAddress, readMessage, type Target, videoIdOf } from "./listen.js";

const ID = "dQw4w9WgXcQ";
const NOW = 100_000;

describe("videoIdOf", () => {
  test.each([
    `https://www.youtube.com/watch?v=${ID}`,
    `https://youtube.com/watch?list=RD1&v=${ID}&t=5`,
    `https://m.youtube.com/watch?v=${ID}`,
    `https://music.youtube.com/watch?v=${ID}`,
    `https://youtu.be/${ID}?t=5`,
    `https://www.youtube.com/shorts/${ID}`,
    `https://www.youtube.com/embed/${ID}`,
    `https://www.youtube.com/live/${ID}?feature=share`,
  ])("reads %s", (uri) => {
    expect(videoIdOf(uri)).toBe(ID);
  });

  test.each([
    null,
    "",
    "not a url",
    `http://www.youtube.com/watch?v=${ID}`,
    `https://youtube.com.evil.example/watch?v=${ID}`,
    `https://notyoutube.com/watch?v=${ID}`,
    `https://soundcloud.com/watch?v=${ID}`,
    "https://www.youtube.com/watch?v=short",
    `https://www.youtube.com/watch?v=${ID}x`,
    "https://www.youtube.com/watch?v=dQw4w9WgXc%2F",
    "https://www.youtube.com/watch",
    `https://www.youtube.com/playlist?v=${ID}`,
    `https://www.youtube.com/shorts/${ID}/more`,
    `https://youtu.be/embed/${ID}`,
  ])("refuses %p", (uri) => {
    expect(videoIdOf(uri)).toBeNull();
  });
});

describe("embedUrl", () => {
  test("starts at whole seconds and names the page", () => {
    const url = new URL(embedUrl(ID, "http://localhost:38417", 42.9));
    expect(url.origin + url.pathname).toBe(`https://www.youtube-nocookie.com/embed/${ID}`);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      autoplay: "1",
      playsinline: "1",
      enablejsapi: "1",
      origin: "http://localhost:38417",
      start: "42",
    });
  });

  test("a live stream has no start", () => {
    expect(new URL(embedUrl(ID, "https://panel.example", null)).searchParams.has("start")).toBe(false);
  });
});

describe("readMessage", () => {
  const message = (value: unknown) => readMessage(JSON.stringify(value));

  test("reads the state, the time and the video", () => {
    expect(message({ event: "infoDelivery", info: { playerState: 1, currentTime: 30.5, videoData: { video_id: ID } } })).toEqual({
      kind: "info",
      state: 1,
      time: 30.5,
      videoId: ID,
    });
    expect(message({ event: "initialDelivery", info: { playerState: -1 } })).toEqual({ kind: "info", state: -1, time: null, videoId: null });
  });

  test("reads an error", () => {
    expect(message({ event: "onError", info: 150 })).toEqual({ kind: "error" });
  });

  test("drops what is not a player message", () => {
    for (const data of [undefined, 5, { event: "infoDelivery", info: {} }, "", "{", "null", "[]", '"text"']) expect(readMessage(data)).toBeNull();
    expect(message({ event: "infoDelivery" })).toBeNull();
    expect(message({ event: "somethingElse", info: {} })).toBeNull();
  });

  test("ignores fields of the wrong type", () => {
    expect(message({ event: "infoDelivery", info: { playerState: "1", currentTime: "9", videoData: { video_id: 3 } } })).toEqual({
      kind: "info",
      state: null,
      time: null,
      videoId: null,
    });
  });
});

describe("decide", () => {
  const target = (overrides: Partial<Target> = {}): Target => ({ videoId: ID, position: 60, paused: false, ...overrides });
  const following = (overrides: Partial<Following> = {}): Following => ({
    videoId: ID,
    state: 1,
    time: 60,
    paused: false,
    correctedAt: -Infinity,
    ...overrides,
  });

  test("another track loads its video", () => {
    expect(decide(target({ videoId: "9bZkp7q19f0" }), following(), NOW)).toBe("load");
    expect(decide(target({ videoId: "9bZkp7q19f0" }), following({ state: null }), NOW)).toBe("load");
  });

  test("does nothing while in step, or before the player has answered", () => {
    expect(decide(target(), following(), NOW)).toBe("none");
    expect(decide(target({ position: 63 }), following(), NOW)).toBe("none");
    expect(decide(target({ paused: true }), following({ state: null }), NOW)).toBe("none");
  });

  test("follows a pause once, and a resume", () => {
    expect(decide(target({ paused: true }), following(), NOW)).toBe("pause");
    expect(decide(target({ paused: true }), following({ state: 3 }), NOW)).toBe("pause");
    expect(decide(target({ paused: true }), following({ state: -1 }), NOW)).toBe("none");
    expect(decide(target({ paused: true }), following({ paused: true, state: 1 }), NOW)).toBe("none");
    expect(decide(target(), following({ paused: true, state: 2 }), NOW)).toBe("play");
  });

  test("a video the person paused stays paused", () => {
    expect(decide(target({ position: 200 }), following({ state: 2 }), NOW)).toBe("none");
  });

  test("seeks when more than 3 seconds away, in both directions", () => {
    expect(decide(target({ position: 63.1 }), following(), NOW)).toBe("seek");
    expect(decide(target({ position: 56.9 }), following(), NOW)).toBe("seek");
  });

  test("never seeks while buffering or not started, nor twice within 10 seconds", () => {
    expect(decide(target({ position: 90 }), following({ state: 3 }), NOW)).toBe("none");
    expect(decide(target({ position: 90 }), following({ state: -1 }), NOW)).toBe("none");
    expect(decide(target({ position: 90 }), following({ correctedAt: NOW - 9_999 }), NOW)).toBe("none");
    expect(decide(target({ position: 90 }), following({ correctedAt: NOW - 10_000 }), NOW)).toBe("seek");
  });

  test("a live stream is never moved", () => {
    expect(decide(target({ position: null }), following(), NOW)).toBe("none");
  });

  test("a video that ended starts again only when the server repeats it", () => {
    expect(decide(target({ position: 1 }), following({ state: 0, time: 213 }), NOW)).toBe("seek");
    expect(decide(target({ position: 240 }), following({ state: 0, time: 213 }), NOW)).toBe("none");
  });
});

test("isAddress tells an IP address from a name", () => {
  for (const host of ["127.0.0.1", "192.168.1.20", "[::1]"]) expect(isAddress(host)).toBe(true);
  for (const host of ["localhost", "panel.example.com", "10.example.com"]) expect(isAddress(host)).toBe(false);
});
