import { afterEach, describe, expect, jest, test } from "bun:test";
import { LavalinkManager, type LavalinkNode, type Player, type Track } from "lavalink-client";
import type { MessageKey } from "../i18n.ts";
import { type FakeLavalink, fakeTrack, startFakeLavalink } from "../testing/fakeLavalink.ts";
import type { Args } from "./actions.ts";
import type { AutoplayPlayer } from "./autoplay.ts";
import { autoplayFunction, registerPlayerEvents } from "./events.ts";
import { FailureTracker } from "./failures.ts";
import { PlayerLifecycle } from "./lifecycle.ts";
import { PlayerState } from "./state.ts";

const GUILD = "111111111111111111";
// What the fake answers for the RD mix of "Song A", so autoplay has something to queue.
const MIX_PICK = fakeTrack("Mix Pick", { uri: "https://www.youtube.com/watch?v=song-a&list=RDsong-a" });

let fake: FakeLavalink | undefined;
let manager: LavalinkManager | undefined;
let lifecycle: PlayerLifecycle | undefined;

afterEach(async () => {
  jest.useRealTimers();
  lifecycle?.clearAll();
  if (manager) {
    for (const node of [...manager.nodeManager.nodes.values()]) node.destroy();
  }
  await fake?.stop();
  fake = undefined;
  manager = undefined;
  lifecycle = undefined;
});

interface Notice {
  guildId: string;
  key: MessageKey;
  args?: Args;
}

interface Harness {
  fake: FakeLavalink;
  manager: LavalinkManager;
  player: Player;
  state: PlayerState;
  failures: FailureTracker;
  notices: Notice[];
  refreshed: string[];
  presence: number[];
  cleaned: string[];
  playerPatches: () => Record<string, unknown>[];
}

async function waitUntil(condition: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !condition(); i++) await Bun.sleep(5);
  if (!condition()) throw new Error("condition not met in time");
}

// A real lavalink-client manager on the fake node, wired like the bot; the first title is playing.
async function startPlayer(titles: string[], { autoplayDefault = false } = {}): Promise<Harness> {
  const server = await startFakeLavalink({ tracks: [...titles.map((title) => fakeTrack(title)), MIX_PICK] });
  fake = server;
  const state = new PlayerState(autoplayDefault);
  const failures = new FailureTracker();
  const notices: Notice[] = [];
  const refreshed: string[] = [];
  const presence: number[] = [];
  const cleaned: string[] = [];
  lifecycle = new PlayerLifecycle((guildId) => {
    refreshed.push(guildId);
    return Promise.resolve();
  });
  const lavalink = new LavalinkManager({
    nodes: [{ host: "127.0.0.1", port: server.port, authorization: server.password, id: "fake", retryDelay: 50 }],
    sendToShard: () => undefined,
    autoSkip: true,
    playerOptions: { onEmptyQueue: { autoPlayFunction: autoplayFunction(state, { autoplayTargetCount: 25 }) } },
  });
  manager = lavalink;
  registerPlayerEvents(lavalink, {
    state,
    lifecycle,
    failures,
    notify: (guildId, key, args) => {
      notices.push(args ? { guildId, key, args } : { guildId, key });
      return Promise.resolve();
    },
    updatePresence: (count) => presence.push(count),
    cleanupGuild: (guildId) => cleaned.push(guildId),
  });
  const connected = new Promise<LavalinkNode>((resolve) => lavalink.nodeManager.once("connect", resolve));
  await lavalink.init({ id: "123456789012345678", username: "BeatDockTest" });
  await connected;

  const player = lavalink.createPlayer({ guildId: GUILD, voiceChannelId: "v1", textChannelId: "t1" });
  const result = await player.search({ query: "Song" }, { id: "u1" });
  await player.queue.add(result.tracks);
  const started = new Promise((resolve) => lavalink.once("trackStart", resolve));
  await player.play();
  await started;

  return {
    fake: server,
    manager: lavalink,
    player,
    state,
    failures,
    notices,
    refreshed,
    presence,
    cleaned,
    playerPatches: () =>
      server.requests
        .filter((r) => r.method === "PATCH" && r.path.endsWith(`/players/${GUILD}`))
        .map((r) => r.body as Record<string, unknown>),
  };
}

function lavalinkTrack(h: Harness): unknown {
  return h.fake.players.get(GUILD)?.track;
}

// Like Lavalink, the player has no track once it has ended, so the next play is not a noReplace no-op.
function endTrack(h: Harness, reason: string): void {
  const track = lavalinkTrack(h);
  const player = h.fake.players.get(GUILD);
  if (player) player.track = null;
  h.fake.sendEvent({ op: "event", type: "TrackEndEvent", guildId: GUILD, track, reason });
}

function failTrack(h: Harness): void {
  const exception = { message: "This video is unavailable", severity: "common", cause: "blocked" };
  h.fake.sendEvent({ op: "event", type: "TrackExceptionEvent", guildId: GUILD, track: lavalinkTrack(h), exception });
}

function stickTrack(h: Harness): void {
  h.fake.sendEvent({ op: "event", type: "TrackStuckEvent", guildId: GUILD, track: lavalinkTrack(h), thresholdMs: 10000 });
}

function nextEvent(h: Harness, name: "queueEnd" | "trackError" | "trackStuck" | "trackEnd"): Promise<unknown> {
  return new Promise((resolve) => h.manager.once(name, resolve));
}

async function failures(h: Harness, count: number): Promise<void> {
  for (let i = 0; i < count; i++) {
    const seen = nextEvent(h, "trackError");
    failTrack(h);
    await seen;
  }
}

describe("trackStart", () => {
  test("applies the autoplay default, reports presence and refreshes the player message", async () => {
    const h = await startPlayer(["Song A"], { autoplayDefault: true });
    expect(h.state.isAutoplay(GUILD)).toBe(true);
    expect(h.presence).toEqual([1]);
    await waitUntil(() => h.refreshed.length > 0);
    expect(h.refreshed).toEqual([GUILD]);
  });

  test("keeps a choice the guild already made", async () => {
    const h = await startPlayer(["Song A", "Song B"], { autoplayDefault: true });
    h.state.setAutoplay(GUILD, false);
    const started = new Promise((resolve) => h.manager.once("trackStart", resolve));
    endTrack(h, "finished");
    await started;
    expect(h.state.isAutoplay(GUILD)).toBe(false);
  });
});

describe("trackEnd", () => {
  test("a finished track with more queued refreshes the player message again 500 ms later", async () => {
    const h = await startPlayer(["Song A", "Song B"]);
    await waitUntil(() => h.refreshed.length === 1);
    const started = new Promise((resolve) => h.manager.once("trackStart", resolve));
    endTrack(h, "finished");
    await started;
    await waitUntil(() => h.refreshed.length === 2);
    const second = Date.now();
    await Bun.sleep(350);
    expect(h.refreshed).toHaveLength(2);
    await waitUntil(() => h.refreshed.length === 3);
    expect(Date.now() - second).toBeGreaterThanOrEqual(350);
    expect(h.cleaned).toEqual([]);
  });

  async function expectNoDelayedRefresh(h: Harness, reason: string, act: () => Promise<unknown>): Promise<void> {
    await waitUntil(() => h.refreshed.length === 1);
    const reasons: string[] = [];
    h.manager.on("trackEnd", (_player, _track, payload) => reasons.push(payload.reason));
    const started = new Promise((resolve) => h.manager.once("trackStart", resolve));
    await act();
    await started;
    await waitUntil(() => h.refreshed.length === 2);
    await Bun.sleep(700);
    expect(reasons).toEqual([reason]);
    expect(h.refreshed).toHaveLength(2);
    expect(h.cleaned).toEqual([]);
  }

  test("a track replaced by another does not refresh the player message again 500 ms later", async () => {
    const h = await startPlayer(["Song A", "Song B"]);
    const next = h.player.queue.tracks[0];
    if (!h.manager.utils.isTrack(next)) throw new Error("no queued track");
    await expectNoDelayedRefresh(h, "replaced", async () => {
      await h.player.play({ clientTrack: next });
    });
  });

  test("a stopped track does not refresh the player message again 500 ms later", async () => {
    const h = await startPlayer(["Song A", "Song B"]);
    await expectNoDelayedRefresh(h, "stopped", () => h.player.skip());
  });
});

describe("queueEnd", () => {
  test("without autoplay says the queue ended and tears the guild down", async () => {
    const h = await startPlayer(["Song A"]);
    const ended = nextEvent(h, "queueEnd");
    endTrack(h, "finished");
    await ended;

    expect(h.notices).toEqual([{ guildId: GUILD, key: "QUEUE_ENDED" }]);
    expect(h.cleaned).toEqual([GUILD]);
    expect(h.presence.at(-1)).toBe(0);
  });

  test("a last track that failed to load is reported as unplayable, by title", async () => {
    const h = await startPlayer(["Song A"]);
    const ended = nextEvent(h, "queueEnd");
    endTrack(h, "loadFailed");
    await ended;
    expect(h.notices).toEqual([{ guildId: GUILD, key: "TRACK_UNPLAYABLE", args: ["Song A"] }]);
  });

  test("an untitled unplayable track comes back as a null title for the caller to translate", async () => {
    const h = await startPlayer(["Song A"]);
    const current = h.player.queue.current;
    if (current) current.info.title = "";
    const ended = nextEvent(h, "queueEnd");
    endTrack(h, "loadFailed");
    await ended;
    expect(h.notices).toEqual([{ guildId: GUILD, key: "TRACK_UNPLAYABLE", args: [null] }]);
  });

  test("with autoplay on, waits 5 s for autoplay before saying anything", async () => {
    const h = await startPlayer(["Song B"]);
    h.state.setAutoplay(GUILD, true);
    jest.useFakeTimers();
    const ended = nextEvent(h, "queueEnd");
    endTrack(h, "finished");
    await ended;

    jest.advanceTimersByTime(4999);
    expect(h.notices).toEqual([]);
    expect(h.cleaned).toEqual([]);
    jest.advanceTimersByTime(1);
    expect(h.notices).toEqual([{ guildId: GUILD, key: "QUEUE_ENDED" }]);
    expect(h.cleaned).toEqual([GUILD]);
  });

  test("with autoplay on, a track that starts during the wait keeps the guild", async () => {
    const h = await startPlayer(["Song B"]);
    h.state.setAutoplay(GUILD, true);
    jest.useFakeTimers();
    const ended = nextEvent(h, "queueEnd");
    endTrack(h, "finished");
    await ended;

    const [track] = (await h.player.search({ query: "Mix" }, { id: "u1" })).tracks;
    if (!track) throw new Error("no track");
    await h.player.queue.add(track);
    await h.player.play();
    jest.advanceTimersByTime(5000);

    expect(h.notices).toEqual([]);
    expect(h.cleaned).toEqual([]);
  });

  test("with autoplay on, a track that starts during the wait cancels it, so a later teardown says nothing", async () => {
    const h = await startPlayer(["Song B"]);
    h.state.setAutoplay(GUILD, true);
    jest.useFakeTimers();
    const ended = nextEvent(h, "queueEnd");
    endTrack(h, "finished");
    await ended;

    const [track] = (await h.player.search({ query: "Mix" }, { id: "u1" })).tracks;
    if (!h.manager.utils.isTrack(track)) throw new Error("no track");
    const started = new Promise((resolve) => h.manager.once("trackStart", resolve));
    await h.player.play({ clientTrack: track });
    // The fake sends the track start from a timer too.
    jest.advanceTimersByTime(1);
    await started;
    // Destroyed elsewhere, as when the bot is kicked from the voice channel.
    await h.player.destroy();
    jest.advanceTimersByTime(4999);

    expect(h.notices).toEqual([]);
    expect(h.cleaned).toEqual([]);
  });

  test("with autoplay on, a player still marked as playing at the end of the wait keeps the guild", async () => {
    const h = await startPlayer(["Song B"]);
    h.state.setAutoplay(GUILD, true);
    jest.useFakeTimers();
    const ended = nextEvent(h, "queueEnd");
    endTrack(h, "finished");
    await ended;

    // A resume marks the player as playing without a track start.
    await h.player.pause();
    await h.player.resume();
    expect(h.player.queue.current).toBeNull();
    expect(h.player.playing).toBe(true);
    jest.advanceTimersByTime(5000);

    expect(h.notices).toEqual([]);
    expect(h.cleaned).toEqual([]);
  });
});

describe("playback failures", () => {
  test("three in a row disable autoplay, stop the queue and notify once", async () => {
    const h = await startPlayer(["Song A", "Song B", "Song C"]);
    h.state.setAutoplay(GUILD, true);
    await failures(h, 2);
    const stuck = nextEvent(h, "trackStuck");
    stickTrack(h);
    await stuck;

    await waitUntil(() => h.notices.length > 0);
    expect(h.notices).toEqual([{ guildId: GUILD, key: "PLAYBACK_UNAVAILABLE" }]);
    expect(h.state.isAutoplay(GUILD)).toBe(false);
    await waitUntil(() => h.player.queue.tracks.length === 0);
    expect(h.playerPatches().at(-1)).toMatchObject({ track: { encoded: null } });
  });

  // Three failures in all: lavalink-client destroys the player itself on a fourth within 35 s.
  test("a finished track resets the streak", async () => {
    const h = await startPlayer(["Song A", "Song B", "Song C"]);
    await failures(h, 2);
    const started = new Promise((resolve) => h.manager.once("trackStart", resolve));
    endTrack(h, "finished");
    await started;
    await failures(h, 1);
    await Bun.sleep(20);
    expect(h.notices).toEqual([]);
  });

  test("after the notice, the queue end that follows says nothing more", async () => {
    const h = await startPlayer(["Song A", "Song B"]);
    // The breaker's stop makes Lavalink end the track as "stopped", which ends the queue.
    const ended = nextEvent(h, "queueEnd");
    await failures(h, 3);
    await waitUntil(() => h.notices.length > 0);
    await ended;

    expect(h.notices).toEqual([{ guildId: GUILD, key: "PLAYBACK_UNAVAILABLE" }]);
    expect(h.cleaned).toEqual([GUILD]);
  });

  test("destroying the player forgets the streak", async () => {
    const h = await startPlayer(["Song A"]);
    await failures(h, 3);
    expect(h.failures.hasNotified(GUILD)).toBe(true);
    await h.player.destroy();
    expect(h.failures.hasNotified(GUILD)).toBe(false);
  });
});

describe("autoplayFunction", () => {
  test("refills an ended queue from the mix, tagged as autoplay, and keeps playing", async () => {
    const h = await startPlayer(["Song A"]);
    h.state.setAutoplay(GUILD, true);
    const started = new Promise<Track | null>((resolve) => h.manager.once("trackStart", (_player, track) => resolve(track)));
    endTrack(h, "finished");

    const track = await started;
    expect(track?.info.title).toBe("Mix Pick");
    expect(track?.userData).toMatchObject({ autoplay: true });
    expect(h.fake.players.get(GUILD)?.track?.info.title).toBe("Mix Pick");
    expect(h.notices).toEqual([]);
  });

  test("does nothing while autoplay is off", async () => {
    const h = await startPlayer(["Song A"]);
    const searches = (): number => h.fake.requests.filter((r) => r.path.endsWith("/loadtracks")).length;
    const before = searches();
    const ended = nextEvent(h, "queueEnd");
    endTrack(h, "finished");
    await ended;
    expect(searches()).toBe(before);
  });

  function stubTrack(identifier: string, title: string): Track {
    const uri = `https://www.youtube.com/watch?v=${identifier}`;
    const info = { identifier, title, author: "Artist", duration: 180000, artworkUrl: null, uri, sourceName: "youtube" as const };
    return { info: { ...info, isSeekable: true, isStream: false, isrc: null }, pluginInfo: {} };
  }

  // Stub players: the fake cannot pause a search halfway or fail a queue add.
  function stubPlayer(onSearch: () => void, add: () => Promise<unknown>): AutoplayPlayer & { guildId: string; queue: { add: () => Promise<unknown> } } {
    return {
      guildId: GUILD,
      queue: { current: null, previous: [], tracks: [], add },
      search: () => {
        onSearch();
        return Promise.resolve({ tracks: [stubTrack("other", "Other")] });
      },
    };
  }

  test("re-checks the flag after the search, so turning autoplay off meanwhile queues nothing", async () => {
    const state = new PlayerState(false);
    state.setAutoplay(GUILD, true);
    let added = false;
    const player = stubPlayer(
      () => state.setAutoplay(GUILD, false),
      () => {
        added = true;
        return Promise.resolve();
      },
    );
    await autoplayFunction(state, { autoplayTargetCount: 25 })(player, stubTrack("song-a", "Song A"));
    expect(added).toBe(false);
  });

  test("a failure is logged, not thrown", async () => {
    const state = new PlayerState(false);
    state.setAutoplay(GUILD, true);
    const player = stubPlayer(
      () => undefined,
      () => Promise.reject(new Error("queue store down")),
    );
    await expect(autoplayFunction(state, { autoplayTargetCount: 25 })(player, stubTrack("song-a", "Song A"))).resolves.toBeUndefined();
  });
});
