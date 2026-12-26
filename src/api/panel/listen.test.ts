import { describe, expect, test } from "bun:test";
import { createFollower, decide, embedUrl, type Following, isAddress, type PlayerMessage, readMessage, type Target, targetOf, verdict, videoIdOf } from "./listen.js";
import { type GuildView, parsePlayer, type PlayerView } from "./shared.js";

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

const info = (videoId: string, state: number, time: number): PlayerMessage => ({ kind: "info", videoId, state, time });

// The follower over a player that only writes down what it is told.
function startFollowing() {
  const log: unknown[][] = [];
  const failed: string[] = [];
  let isOpen = false;
  let answered = false;
  let hear: (message: PlayerMessage) => void = () => undefined;
  const follower = createFollower(
    (receive) => {
      hear = receive;
      return {
        command: (func, ...args) => void log.push([func, ...args]),
        close: () => {
          isOpen = answered = false;
          log.push(["close"]);
        },
        answered: () => answered,
        open: (src) => {
          isOpen = true;
          log.push(["open", new URL(src).pathname]);
        },
      };
    },
    "http://localhost",
    (videoId) => failed.push(videoId),
  );
  const say = (message: PlayerMessage): void => {
    // As in the page, a removed iframe is no longer heard.
    if (!isOpen) return;
    answered = true;
    hear(message);
  };
  const follow = (videoId: string, position: number, paused = false): void => follower.follow(() => ({ videoId, position, paused }));
  return { follower, follow, say, log, failed };
}

describe("following a server", () => {
  const OTHER = "9bZkp7q19f0";

  test("opens the player once and changes the track in the same one", () => {
    const { follow, say, log } = startFollowing();
    follow(ID, 10);
    say(info(ID, 1, 10));
    follow(OTHER, 2);
    expect(log).toEqual([["open", `/embed/${ID}`], ["loadVideoById", OTHER, 2]]);
  });

  test("the last words of the previous video do not move the new one", () => {
    const { follow, say, log } = startFollowing();
    follow(ID, 200);
    say(info(ID, 1, 200));
    follow(OTHER, 0);
    say(info(ID, 1, 201));
    expect(log).toHaveLength(2);
  });

  test("passes on a pause, a resume and a jump, once each", () => {
    const { follow, say, log } = startFollowing();
    follow(ID, 10);
    say(info(ID, 1, 10));
    follow(ID, 10, true);
    follow(ID, 10, true);
    say(info(ID, 2, 10));
    follow(ID, 10);
    say(info(ID, 1, 10));
    follow(ID, 90);
    follow(ID, 91);
    expect(log.slice(1)).toEqual([["pauseVideo"], ["playVideo"], ["seekTo", 90, true]]);
  });

  test("a video that fails is named, and after closing the next one gets a new player", () => {
    const { follower, follow, say, log, failed } = startFollowing();
    follow(ID, 0);
    say({ kind: "error" });
    expect(failed).toEqual([ID]);
    follower.close();
    say(info(ID, 1, 5));
    follow(OTHER, 0);
    expect(log.slice(1)).toEqual([["close"], ["open", `/embed/${OTHER}`]]);
  });
});

describe("what a new answer means for an open player", () => {
  const guild = { id: "1" } as GuildView;
  const player = (extra: object): PlayerView => ({ autoplay: false, track: null, ...extra }) as PlayerView;
  const track = (uri: string) => ({ track: { uri } });
  const now = Date.now();

  test.each([
    ["another server is chosen", { ...guild, id: "2" }, player(track(`https://youtu.be/${ID}`)), "close"],
    ["the server has no player, as after signing out", guild, undefined, "close"],
    ["a YouTube track plays", guild, player(track(`https://youtu.be/${ID}`)), "follow"],
    ["a track from elsewhere plays", guild, player(track("https://soundcloud.com/a/b")), "refuse"],
    ["nothing plays", guild, player({}), "close"],
    ["autoplay is choosing the next song", guild, player({ autoplay: true }), "wait"],
  ] as const)("%s", (_name, chosen, current, expected) => {
    expect(verdict("1", { guild: chosen, player: current, fetchedAt: now }, now)).toBe(expected);
  });

  test("autoplay that finds nothing for more than five seconds closes it", () => {
    expect(verdict("1", { guild, player: player({ autoplay: true }), fetchedAt: now }, now - 6000)).toBe("close");
  });
});

test("a video follows the server's position, but plays on its own while the bot waits for someone to join", () => {
  const track = { title: "One", durationMs: 60_000 };
  const targetFor = (waiting: boolean) =>
    targetOf({ guild: undefined, player: parsePlayer({ player: { playing: true, waiting, positionMs: 10_000, track } }) ?? undefined, fetchedAt: Date.now() }, "abc");
  expect(targetFor(false).position).toBeCloseTo(10, 0);
  expect(targetFor(true)).toEqual({ videoId: "abc", position: null, paused: false });
});
