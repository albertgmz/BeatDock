import { afterEach, describe, expect, test } from "bun:test";
import { EQList, LavalinkManager, type LavalinkNode, type Player, type SearchResult } from "lavalink-client";
import { type FakeLavalink, fakeTrack, startFakeLavalink } from "../testing/fakeLavalink.ts";
import {
  type ActionContext,
  applyEqPreset,
  back,
  enqueue,
  clampVolume,
  clear,
  cycleLoop,
  jumpTo,
  nextLoopMode,
  nowPlaying,
  paginate,
  pause,
  queuePage,
  radio,
  resetFilters,
  resume,
  seek,
  setAutoplay,
  setLoop,
  setVolume,
  shuffle,
  skip,
  stop,
  stopInVoice,
  toggleAutoplay,
  toggleFilter,
  togglePause,
} from "./actions.ts";
import { PlayerLifecycle } from "./lifecycle.ts";
import { PlayerState } from "./state.ts";

const GUILD = "111111111111111111";

describe("nextLoopMode", () => {
  test("cycles off -> track -> queue -> off", () => {
    expect(nextLoopMode("off")).toBe("track");
    expect(nextLoopMode("track")).toBe("queue");
    expect(nextLoopMode("queue")).toBe("off");
  });
});

describe("clampVolume", () => {
  test("keeps 0..100 and truncates fractions", () => {
    expect(clampVolume(0, 80)).toBe(0);
    expect(clampVolume(100, 80)).toBe(100);
    expect(clampVolume(55.9, 80)).toBe(55);
  });

  test("clamps out-of-range values", () => {
    expect(clampVolume(150, 80)).toBe(100);
    expect(clampVolume(-5, 80)).toBe(0);
  });

  test("falls back for values that are not numbers", () => {
    expect(clampVolume(Number.NaN, 80)).toBe(80);
    expect(clampVolume(Number.POSITIVE_INFINITY, 80)).toBe(80);
  });
});

describe("paginate", () => {
  const items = Array.from({ length: 20 }, (_, i) => i);

  test("an empty list is a single empty page", () => {
    expect(paginate([], 3)).toEqual({
      items: [],
      currentPage: 1,
      totalPages: 1,
      totalItems: 0,
      hasNext: false,
      hasPrevious: false,
      startIndex: 0,
      endIndex: 0,
    });
  });

  test("pages hold nine items by default", () => {
    expect(paginate(items, 1)).toMatchObject({ items: [0, 1, 2, 3, 4, 5, 6, 7, 8], totalPages: 3, hasNext: true, hasPrevious: false });
    expect(paginate(items, 2)).toMatchObject({ startIndex: 9, endIndex: 18, hasNext: true, hasPrevious: true });
    expect(paginate(items, 3)).toMatchObject({ items: [18, 19], startIndex: 18, endIndex: 20, hasNext: false });
  });

  test("clamps the requested page into range", () => {
    expect(paginate(items, 0).currentPage).toBe(1);
    expect(paginate(items, 99).currentPage).toBe(3);
  });

  test("honours a custom page size", () => {
    expect(paginate(items, 2, 5)).toMatchObject({ items: [5, 6, 7, 8, 9], totalPages: 4 });
  });
});

let fake: FakeLavalink | undefined;
let manager: LavalinkManager | undefined;
let lifecycle: PlayerLifecycle | undefined;

afterEach(async () => {
  lifecycle?.clearAll();
  if (manager) {
    for (const node of [...manager.nodeManager.nodes.values()]) node.destroy();
  }
  await fake?.stop();
  fake = undefined;
  manager = undefined;
  lifecycle = undefined;
});

interface Harness {
  fake: FakeLavalink;
  player: Player;
  ctx: ActionContext;
  updates: string[];
  patches: () => Record<string, unknown>[];
  playingTitle: () => string | undefined;
}

async function waitUntil(condition: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !condition(); i++) await Bun.sleep(5);
  if (!condition()) throw new Error("condition not met in time");
}

// Real lavalink-client player on the fake node; the first title is playing, the rest are queued.
// An idle player only has the titles available to search.
async function startPlayer(titles: string[], { started = true, idle = false } = {}): Promise<Harness> {
  const server = await startFakeLavalink({ tracks: titles.map((title) => fakeTrack(title)) });
  fake = server;
  const lavalink = new LavalinkManager({
    nodes: [{ host: "127.0.0.1", port: server.port, authorization: server.password, id: "fake", retryDelay: 50 }],
    sendToShard: () => undefined,
    autoSkip: true,
  });
  manager = lavalink;
  const connected = new Promise<LavalinkNode>((resolve) => lavalink.nodeManager.once("connect", resolve));
  await lavalink.init({ id: "123456789012345678", username: "BeatDockTest" });
  await connected;

  const player = lavalink.createPlayer({ guildId: GUILD, voiceChannelId: "v1", textChannelId: "t1" });
  if (titles.length > 0 && !idle) {
    const result = await player.search({ query: "Song" }, { id: "u1" });
    await player.queue.add(result.tracks);
    await player.play();
    if (started) await startTrack(server, lavalink);
  }

  const updates: string[] = [];
  lifecycle = new PlayerLifecycle((guildId) => {
    updates.push(guildId);
    return Promise.resolve();
  });
  const patches = (): Record<string, unknown>[] =>
    server.requests
      .filter((r) => r.method === "PATCH" && r.path.endsWith(`/players/${GUILD}`))
      .map((r) => r.body as Record<string, unknown>);
  return {
    fake: server,
    player,
    ctx: { state: new PlayerState(false), lifecycle },
    updates,
    patches,
    playingTitle: () => server.players.get(GUILD)?.track?.info.title,
  };
}

async function startTrack(server: FakeLavalink, lavalink: LavalinkManager): Promise<void> {
  const started = new Promise((resolve) => lavalink.once("trackStart", resolve));
  server.sendEvent({ op: "event", type: "TrackStartEvent", guildId: GUILD, track: server.players.get(GUILD)?.track });
  await started;
}

// After a skip PATCH the fake, like Lavalink, reports the stopped track; then the client plays the next one.
async function finishSkip(h: Harness): Promise<void> {
  await waitUntil(() => h.fake.players.get(GUILD)?.track != null);
}

describe("every action without a player", () => {
  test("answers NOTHING_PLAYING", async () => {
    const ctx: ActionContext = { state: new PlayerState(false), lifecycle: new PlayerLifecycle(() => Promise.resolve()) };
    const results = [
      await pause(undefined, ctx),
      await resume(undefined, ctx),
      await togglePause(undefined, ctx),
      await skip(undefined, ctx),
      await back(undefined, ctx),
      await stop(undefined, ctx),
      await shuffle(undefined, ctx),
      await clear(undefined, ctx),
      await setLoop(undefined, ctx, "track"),
      await cycleLoop(undefined, ctx),
      await setVolume(undefined, ctx, 50),
      await setAutoplay(undefined, ctx, true),
      await toggleAutoplay(undefined, ctx),
      await jumpTo(undefined, ctx, 0),
      await seek(undefined, ctx, 0),
      await radio(undefined, ctx, { target: 5 }),
      queuePage(undefined, 1),
      nowPlaying(undefined, ctx),
    ];
    for (const result of results) expect(result).toEqual({ ok: false, key: "NOTHING_PLAYING" });
  });
});

const requester = { id: "u2" };

async function search(h: Harness, query: string): Promise<SearchResult> {
  const result = await h.player.search({ query }, { id: "u1" });
  const utils = h.player.LavalinkManager.utils;
  return { ...result, tracks: result.tracks.filter((t) => utils.isTrack(t)) };
}

const asPlaylist = (result: SearchResult, title: string): SearchResult => ({
  ...result,
  loadType: "playlist",
  playlist: { name: title, title, selectedTrack: null, duration: 0 },
});

describe("enqueue", () => {
  test("a search result queues only its first track and starts an idle player", async () => {
    const h = await startPlayer(["Song A", "Song B"], { idle: true });
    const result = await enqueue(h.player, await search(h, "Song"), { requester });

    expect(result).toMatchObject({ ok: true, key: "SONG_ADDED", args: ["Song A"] });
    if (!result.ok) throw new Error(result.key);
    expect(result.tracks.map((t) => t.info.title)).toEqual(["Song A"]);
    expect(h.player.queue.current?.info.title).toBe("Song A");
    expect(h.player.queue.tracks).toEqual([]);
    expect(h.playingTitle()).toBe("Song A");
  });

  test("a playlist queues every track in order", async () => {
    const h = await startPlayer(["Song A", "Song B", "Song C"], { idle: true });
    const result = await enqueue(h.player, asPlaylist(await search(h, "Song"), "Mix"), { requester });

    expect(result).toMatchObject({ ok: true, key: "PLAYLIST_ADDED", args: ["Mix"] });
    expect(h.player.queue.current?.info.title).toBe("Song A");
    expect(h.player.queue.tracks.map((t) => t.info.title)).toEqual(["Song B", "Song C"]);
  });

  test("a single track, as a search selection hands it over, is queued behind the playing one", async () => {
    const h = await startPlayer(["Song A", "Song B"]);
    const [track] = (await search(h, "Song A")).tracks;
    if (!track) throw new Error("no track");
    const before = h.patches().length;

    expect(await enqueue(h.player, track, { requester })).toMatchObject({ ok: true, key: "SONG_ADDED", args: ["Song A"] });
    expect(h.player.queue.tracks.map((t) => t.info.title)).toEqual(["Song B", "Song A"]);
    expect(h.patches()).toHaveLength(before);
    expect(h.playingTitle()).toBe("Song A");
  });

  test("play next puts a track in front of the queue", async () => {
    const h = await startPlayer(["Song A", "Song B", "Song C"]);
    const result = await enqueue(h.player, await search(h, "Song C"), { next: true, requester });

    expect(result).toMatchObject({ ok: true, key: "SONG_ADDED_NEXT", args: ["Song C"] });
    expect(h.player.queue.tracks.map((t) => t.info.title)).toEqual(["Song C", "Song B", "Song C"]);
  });

  test("play next puts a playlist in front of the queue, in order", async () => {
    const h = await startPlayer(["Song A", "Song B", "Other X", "Other Y"]);
    const result = await enqueue(h.player, asPlaylist(await search(h, "Other"), "Others"), { next: true, requester });

    expect(result).toMatchObject({ ok: true, key: "PLAYLIST_ADDED_NEXT", args: ["Others"] });
    expect(h.player.queue.tracks.map((t) => t.info.title)).toEqual(["Other X", "Other Y", "Song B"]);
  });

  test("queued tracks carry the requester", async () => {
    const h = await startPlayer(["Song A"], { idle: true });
    await enqueue(h.player, await search(h, "Song"), { requester });
    expect(h.player.queue.current?.requester).toEqual(requester);
  });

  test("an empty result answers NO_RESULTS and queues nothing", async () => {
    const h = await startPlayer(["Song A"], { idle: true });
    const empty = await search(h, "Nothing matches");

    expect(await enqueue(h.player, empty, { requester })).toEqual({ ok: false, key: "NO_RESULTS" });
    expect(await enqueue(h.player, asPlaylist(empty, "Empty"), { requester })).toEqual({ ok: false, key: "NO_RESULTS" });
    expect(h.player.queue.current).toBeNull();
    expect(h.patches()).toEqual([]);
  });
});

describe("enqueue", () => {
  test("a missing track or playlist title comes back as null for the caller to translate", async () => {
    const h = await startPlayer(["Song A"], { idle: true });
    const result = await search(h, "Song");
    const [track] = result.tracks;
    if (!track) throw new Error("no track");
    track.info.title = "";

    expect(await enqueue(h.player, track, { requester })).toMatchObject({ key: "SONG_ADDED", args: [null] });
    expect(await enqueue(h.player, asPlaylist(result, ""), { requester })).toMatchObject({ key: "PLAYLIST_ADDED", args: [null] });
  });
});

describe("enqueue on a paused or failing player", () => {
  const rejectPatches = (status: number) => ({ method }: { method: string }) => (method === "PATCH" ? status : undefined);

  test("adding to a paused player keeps the paused track and its position", async () => {
    const h = await startPlayer(["Song A", "Song B"], { started: false });
    // The fake's own TrackStartEvent clears a pause that lands before it.
    await waitUntil(() => h.player.playing);
    await h.player.seek(42_000);
    await h.player.pause();
    const before = h.patches().length;

    expect(await enqueue(h.player, await search(h, "Song A"), { requester })).toMatchObject({ ok: true, key: "SONG_ADDED" });
    expect(h.player.queue.tracks.map((t) => t.info.title)).toEqual(["Song B", "Song A"]);
    expect(h.patches()).toHaveLength(before);
    expect(h.player.paused).toBe(true);
    expect(h.player.lastPosition).toBe(42_000);
  });

  test("an idle player paused while idle, as 24/7 allows, starts unpaused", async () => {
    const h = await startPlayer(["Song A"], { idle: true });
    await h.player.pause();

    await enqueue(h.player, await search(h, "Song A"), { requester });
    expect(h.player.queue.current?.info.title).toBe("Song A");
    expect(h.patches().at(-1)).toMatchObject({ paused: false });
    expect(h.player.paused).toBe(false);
    expect(h.playingTitle()).toBe("Song A");
  });

  test.each([400, 500])("a start Lavalink answers with %i fails, queues nothing, and the next request plays", async (status) => {
    const h = await startPlayer(["Song A", "Song B"], { idle: true });
    h.fake.failWith = rejectPatches(status);
    const rejected = enqueue(h.player, asPlaylist(await search(h, "Song"), "Mix"), { requester });
    await expect(rejected).rejects.toThrow("Rejected by the test");
    expect(h.player).toMatchObject({ playing: false, queue: { current: null, tracks: [] } });

    h.fake.failWith = undefined;
    expect(await enqueue(h.player, await search(h, "Song B"), { requester })).toMatchObject({ ok: true, key: "SONG_ADDED" });
    expect(h.playingTitle()).toBe("Song B");
    expect(h.player.queue.tracks).toEqual([]);
  });

  test("a failed start keeps a track another request queued meanwhile, and the next request plays it first", async () => {
    const h = await startPlayer(["Song A", "Song B", "Song C"], { idle: true });
    const [a, b, c] = [await search(h, "Song A"), await search(h, "Song B"), await search(h, "Song C")];
    h.fake.failWith = rejectPatches(500);
    const first = enqueue(h.player, a, { requester });
    const second = enqueue(h.player, b, { requester });
    await expect(first).rejects.toThrow("Rejected by the test");
    expect(await second).toMatchObject({ ok: true });
    // Failing on someone else's track must not lose it either.
    await expect(enqueue(h.player, c, { requester })).rejects.toThrow("Rejected by the test");

    h.fake.failWith = undefined;
    await enqueue(h.player, c, { requester });
    expect(h.playingTitle()).toBe("Song B");
    expect(h.player.queue.tracks.map((t) => t.info.title)).toEqual(["Song C"]);
  });
});

describe("pause and resume", () => {
  test("togglePause pauses, then resumes, and tells Lavalink each time", async () => {
    const h = await startPlayer(["Song A"]);

    expect(await togglePause(h.player, h.ctx)).toEqual({ ok: true, key: "PAUSED" });
    expect(h.patches().at(-1)).toEqual({ paused: true });
    expect(h.fake.players.get(GUILD)?.paused).toBe(true);

    expect(await togglePause(h.player, h.ctx)).toEqual({ ok: true, key: "RESUMED" });
    expect(h.patches().at(-1)).toEqual({ paused: false });
    expect(h.player.paused).toBe(false);
  });

  test("pause when paused and resume when playing change nothing", async () => {
    const h = await startPlayer(["Song A"]);
    expect(await resume(h.player, h.ctx)).toEqual({ ok: false, key: "ALREADY_PLAYING" });
    await pause(h.player, h.ctx);
    const sent = h.patches().length;
    expect(await pause(h.player, h.ctx)).toEqual({ ok: false, key: "ALREADY_PAUSED" });
    expect(h.patches()).toHaveLength(sent);
  });

  test("a successful action schedules a player refresh, a refused one does not", async () => {
    const h = await startPlayer(["Song A"]);
    await resume(h.player, h.ctx);
    await Bun.sleep(150);
    expect(h.updates).toEqual([]);
    await pause(h.player, h.ctx);
    await Bun.sleep(150);
    expect(h.updates).toEqual([GUILD]);
  });
});

describe("skip", () => {
  test("stops the current track so the next one plays", async () => {
    const h = await startPlayer(["Song A", "Song B"]);
    expect(await skip(h.player, h.ctx)).toEqual({ ok: true, key: "SONG_SKIPPED" });
    expect(h.patches().at(-1)).toEqual({ track: { encoded: null }, paused: false });
    await finishSkip(h);
    expect(h.playingTitle()).toBe("Song B");
  });

  test("on the last track without autoplay it refuses and sends nothing", async () => {
    const h = await startPlayer(["Song A"]);
    const sent = h.patches().length;
    expect(await skip(h.player, h.ctx)).toEqual({ ok: false, key: "QUEUE_EMPTY" });
    expect(h.patches()).toHaveLength(sent);
  });

  test("on the last track with loop on and no autoplay it refuses too", async () => {
    const h = await startPlayer(["Song A"]);
    await h.player.setRepeatMode("track");
    expect(await skip(h.player, h.ctx)).toEqual({ ok: false, key: "QUEUE_EMPTY" });
  });

  test("on the last track with autoplay it stops the track so autoplay can refill", async () => {
    const h = await startPlayer(["Song A"]);
    h.ctx.state.setAutoplay(GUILD, true);
    expect(await skip(h.player, h.ctx)).toEqual({ ok: true, key: "SONG_SKIPPED" });
    expect(h.patches().at(-1)).toEqual({ track: { encoded: null }, paused: false });
  });
});

describe("back", () => {
  test("on the first track there is nothing to go back to", async () => {
    const h = await startPlayer(["Song A", "Song B"]);
    expect(await back(h.player, h.ctx)).toEqual({ ok: false, key: "NO_PREVIOUS_SONG" });
  });

  test("replays the previous track and puts the current one back in front", async () => {
    const h = await startPlayer(["Song A", "Song B", "Song C"]);
    await skip(h.player, h.ctx);
    await finishSkip(h);
    await startTrack(h.fake, h.player.LavalinkManager);
    expect(h.player.queue.previous.map((t) => t.info.title)).toEqual(["Song A"]);

    const result = await back(h.player, h.ctx);

    expect(result).toMatchObject({ ok: true, key: "PLAYING_PREVIOUS", args: ["Song A"] });
    expect(h.playingTitle()).toBe("Song A");
    expect(h.player.queue.current?.pluginInfo.clientData?.previousTrack).toBe(true);
    expect(h.player.queue.tracks.map((t) => t.info.title)).toEqual(["Song B", "Song C"]);
    expect(h.player.queue.previous).toEqual([]);
  });

  test("a previous track Lavalink rejects leaves the current one, the queue and the history as they were", async () => {
    const h = await startPlayer(["Song A", "Song B", "Song C"]);
    await skip(h.player, h.ctx);
    await finishSkip(h);
    await startTrack(h.fake, h.player.LavalinkManager);
    h.fake.failWith = ({ method }) => (method === "PATCH" ? 500 : undefined);

    await expect(back(h.player, h.ctx)).rejects.toThrow("Rejected by the test");
    expect(h.player.queue.current?.info.title).toBe("Song B");
    expect(h.player.queue.tracks.map((t) => t.info.title)).toEqual(["Song C"]);
    expect(h.player.queue.previous.map((t) => t.info.title)).toEqual(["Song A"]);
  });

  test("an untitled previous track comes back as a null title for the caller to translate", async () => {
    const h = await startPlayer(["Song A", "Song B"]);
    await skip(h.player, h.ctx);
    await finishSkip(h);
    const [previous] = h.player.queue.previous;
    if (!previous) throw new Error("no history");
    previous.info.title = "";

    const result = await back(h.player, h.ctx);

    expect(result).toMatchObject({ ok: true, key: "PLAYING_PREVIOUS", args: [null], track: previous });
  });
});

describe("stop", () => {
  test("destroys the player, resets autoplay and cancels pending timers", async () => {
    const h = await startPlayer(["Song A", "Song B"]);
    h.ctx.state.setAutoplay(GUILD, true);
    let queueEndFired = false;
    h.ctx.lifecycle.scheduleQueueEnd(GUILD, 50, () => (queueEndFired = true));

    expect(await stop(h.player, h.ctx)).toEqual({ ok: true, key: "STOPPED_PLAYBACK" });

    expect(h.player.LavalinkManager.getPlayer(GUILD)).toBeUndefined();
    expect(h.fake.requests.at(-1)?.method).toBe("DELETE");
    expect(h.fake.players.has(GUILD)).toBe(false);
    const state = h.ctx.state;
    expect(state.isAutoplay(GUILD)).toBe(false);
    await Bun.sleep(100);
    expect(queueEndFired).toBe(false);
  });
});

function nextOutcome(manager: Harness["player"]["LavalinkManager"]): Promise<string> {
  return new Promise((resolve) => {
    manager.once("trackStart", (_player, track) => resolve(`start ${track?.info.title}`));
    manager.once("queueEnd", () => resolve("queue end"));
  });
}

describe("stopInVoice", () => {
  test("stops the track and clears the queue but keeps the player", async () => {
    const h = await startPlayer(["Song A", "Song B"]);
    h.ctx.state.setAutoplay(GUILD, true);

    expect(await stopInVoice(h.player, h.ctx)).toEqual({ ok: true, key: "STOPPED_PLAYBACK" });

    expect(h.player.LavalinkManager.getPlayer(GUILD)).toBe(h.player);
    expect(h.player.queue.tracks).toEqual([]);
    expect(h.fake.players.get(GUILD)?.track).toBeNull();
    expect(h.fake.requests.some((r) => r.method === "DELETE")).toBe(false);
    expect(h.ctx.state.isAutoplay(GUILD)).toBe(false);
  });

  test("cancels a pending queue end and player-message refresh", async () => {
    const h = await startPlayer(["Song A"]);
    let queueEndFired = false;
    h.ctx.lifecycle.scheduleQueueEnd(GUILD, 50, () => (queueEndFired = true));
    h.ctx.lifecycle.schedulePlayerUpdate(GUILD, 50);

    await stopInVoice(h.player, h.ctx);
    await Bun.sleep(100);

    expect(queueEndFired).toBe(false);
    expect(h.updates).toEqual([]);
  });
});

describe("stopInVoice", () => {
  // An idle player has no track to stop; a stop request would leave flags only a queue end clears.
  describe("on an idle player", () => {
    async function stoppedIdle(): Promise<Harness> {
      const h = await startPlayer(["Song A"], { idle: true });
      await h.player.connect();
      await stopInVoice(h.player, h.ctx);
      return h;
    }

    async function playSongA(h: Harness): Promise<void> {
      const [track] = (await h.player.search({ query: "Song A" }, { id: "u1" })).tracks;
      if (!track) throw new Error("no track");
      await h.player.queue.add(track);
      await h.player.play();
      await startTrack(h.fake, h.player.LavalinkManager);
    }

    function finishTrack(h: Harness): void {
      const player = h.fake.players.get(GUILD);
      const track = player?.track;
      if (player) player.track = null;
      h.fake.sendEvent({ op: "event", type: "TrackEndEvent", guildId: GUILD, track, reason: "finished" });
    }

    test("a later queue end still runs autoplay", async () => {
      const h = await stoppedIdle();
      const autoplayed: string[] = [];
      const { playerOptions } = h.player.LavalinkManager.options;
      if (!playerOptions) throw new Error("no player options");
      playerOptions.onEmptyQueue = {
        autoPlayFunction: (_player, last) => {
          autoplayed.push(last.info.title);
          return Promise.resolve();
        },
      };
      await playSongA(h);
      const ended = new Promise((resolve) => h.player.LavalinkManager.once("queueEnd", resolve));
      finishTrack(h);
      await ended;

      expect(autoplayed).toEqual(["Song A"]);
    });

    test("a track looped afterwards still repeats", async () => {
      const h = await stoppedIdle();
      await playSongA(h);
      await h.player.setRepeatMode("track");
      const manager = h.player.LavalinkManager;
      const next = nextOutcome(manager);
      finishTrack(h);

      expect(await next).toBe("start Song A");
    });
  });
});

describe("shuffle", () => {
  test("refuses an empty queue", async () => {
    const h = await startPlayer(["Song A"]);
    expect(await shuffle(h.player, h.ctx)).toEqual({ ok: false, key: "QUEUE_EMPTY" });
  });

  test("refuses while autoplay is on", async () => {
    const h = await startPlayer(["Song A", "Song B"]);
    h.ctx.state.setAutoplay(GUILD, true);
    expect(await shuffle(h.player, h.ctx)).toEqual({ ok: false, key: "AUTOPLAY_BLOCKS_ACTION" });
  });

  test("one queued track stays put", async () => {
    const h = await startPlayer(["Song A", "Song B"]);
    expect(await shuffle(h.player, h.ctx)).toEqual({ ok: true, key: "QUEUE_SHUFFLED" });
    expect(h.player.queue.tracks.map((t) => t.info.title)).toEqual(["Song B"]);
  });

  test("two queued tracks swap", async () => {
    const h = await startPlayer(["Song A", "Song B", "Song C"]);
    expect(await shuffle(h.player, h.ctx)).toEqual({ ok: true, key: "QUEUE_SHUFFLED" });
    expect(h.player.queue.tracks.map((t) => t.info.title)).toEqual(["Song C", "Song B"]);
  });
});

describe("clear", () => {
  test("refuses an empty queue", async () => {
    const h = await startPlayer(["Song A"]);
    expect(await clear(h.player, h.ctx)).toEqual({ ok: false, key: "QUEUE_EMPTY" });
  });

  test("refuses while autoplay is on", async () => {
    const h = await startPlayer(["Song A", "Song B"]);
    h.ctx.state.setAutoplay(GUILD, true);
    expect(await clear(h.player, h.ctx)).toEqual({ ok: false, key: "AUTOPLAY_BLOCKS_ACTION" });
    expect(h.player.queue.tracks).toHaveLength(1);
  });

  test("empties the queue and keeps the current track", async () => {
    const h = await startPlayer(["Song A", "Song B", "Song C"]);
    expect(await clear(h.player, h.ctx)).toEqual({ ok: true, key: "QUEUE_CLEARED" });
    expect(h.player.queue.tracks).toEqual([]);
    expect(h.player.queue.current?.info.title).toBe("Song A");
  });
});

describe("loop", () => {
  test("cycleLoop walks off -> track -> queue -> off with its messages", async () => {
    const h = await startPlayer(["Song A"]);
    expect(await cycleLoop(h.player, h.ctx)).toEqual({ ok: true, key: "LOOP_TRACK_ENABLED" });
    expect(h.player.repeatMode).toBe("track");
    expect(await cycleLoop(h.player, h.ctx)).toEqual({ ok: true, key: "LOOP_QUEUE_ENABLED" });
    expect(h.player.repeatMode).toBe("queue");
    expect(await cycleLoop(h.player, h.ctx)).toEqual({ ok: true, key: "LOOP_DISABLED" });
    expect(h.player.repeatMode).toBe("off");
  });

  test("setLoop sets a mode directly", async () => {
    const h = await startPlayer(["Song A"]);
    expect(await setLoop(h.player, h.ctx, "queue")).toEqual({ ok: true, key: "LOOP_QUEUE_ENABLED" });
    expect(h.player.repeatMode).toBe("queue");
  });

  test("is refused while autoplay is on", async () => {
    const h = await startPlayer(["Song A"]);
    h.ctx.state.setAutoplay(GUILD, true);
    expect(await cycleLoop(h.player, h.ctx)).toEqual({ ok: false, key: "AUTOPLAY_BLOCKS_ACTION" });
    expect(h.player.repeatMode).toBe("off");
  });
});

describe("volume", () => {
  test("sets 0 and 100 as given", async () => {
    const h = await startPlayer(["Song A"]);
    expect(await setVolume(h.player, h.ctx, 0)).toEqual({ ok: true, key: "VOLUME_SET", args: [0] });
    expect(h.patches().at(-1)).toEqual({ volume: 0 });
    expect(await setVolume(h.player, h.ctx, 100)).toEqual({ ok: true, key: "VOLUME_SET", args: [100] });
    expect(h.fake.players.get(GUILD)?.volume).toBe(100);
  });

  test("clamps out-of-range levels", async () => {
    const h = await startPlayer(["Song A"]);
    expect(await setVolume(h.player, h.ctx, 150)).toEqual({ ok: true, key: "VOLUME_SET", args: [100] });
    expect(await setVolume(h.player, h.ctx, -5)).toEqual({ ok: true, key: "VOLUME_SET", args: [0] });
    expect(h.patches().at(-1)).toEqual({ volume: 0 });
  });

  test("a level that is not a number keeps the current volume", async () => {
    const h = await startPlayer(["Song A"]);
    await setVolume(h.player, h.ctx, 40);
    expect(await setVolume(h.player, h.ctx, Number.NaN)).toEqual({ ok: true, key: "VOLUME_SET", args: [40] });
  });
});

describe("autoplay", () => {
  test("toggleAutoplay flips the guild's flag with its messages", async () => {
    const h = await startPlayer(["Song A"]);
    expect(await toggleAutoplay(h.player, h.ctx)).toEqual({ ok: true, key: "AUTOPLAY_ENABLED" });
    expect(h.ctx.state.isAutoplay(GUILD)).toBe(true);
    expect(await toggleAutoplay(h.player, h.ctx)).toEqual({ ok: true, key: "AUTOPLAY_DISABLED" });
    expect(h.ctx.state.isAutoplay(GUILD)).toBe(false);
  });

  test("enabling turns loop off, disabling leaves loop alone", async () => {
    const h = await startPlayer(["Song A"]);
    await h.player.setRepeatMode("queue");
    await setAutoplay(h.player, h.ctx, true);
    expect(h.player.repeatMode).toBe("off");
    await h.player.setRepeatMode("track");
    await setAutoplay(h.player, h.ctx, false);
    expect(h.player.repeatMode).toBe("track");
  });
});

describe("jumpTo", () => {
  test("drops the tracks before the target and skips to it", async () => {
    const h = await startPlayer(["Song A", "Song B", "Song C", "Song D"]);
    const result = await jumpTo(h.player, h.ctx, 1);
    expect(result).toMatchObject({ ok: true, key: "QUEUE_JUMPED", args: ["Song C"] });
    expect(h.patches().at(-1)).toEqual({ track: { encoded: null }, paused: false });
    await finishSkip(h);
    expect(h.playingTitle()).toBe("Song C");
    expect(h.player.queue.tracks.map((t) => t.info.title)).toEqual(["Song D"]);
  });

  test("an untitled target comes back as a null title for the caller to translate", async () => {
    const h = await startPlayer(["Song A", "Song B"]);
    const [target] = h.player.queue.tracks;
    if (!target) throw new Error("empty queue");
    target.info.title = "";
    expect(await jumpTo(h.player, h.ctx, 0)).toMatchObject({ ok: true, key: "QUEUE_JUMPED", args: [null], track: target });
  });

  test("rejects an index outside the queue", async () => {
    const h = await startPlayer(["Song A", "Song B"]);
    for (const index of [-1, 1, 0.5]) {
      expect(await jumpTo(h.player, h.ctx, index)).toEqual({ ok: false, key: "QUEUE_JUMP_INVALID" });
    }
    expect(h.player.queue.tracks).toHaveLength(1);
  });

  test("refuses an empty queue", async () => {
    const h = await startPlayer(["Song A"]);
    expect(await jumpTo(h.player, h.ctx, 0)).toEqual({ ok: false, key: "QUEUE_EMPTY" });
  });
});

describe("seek", () => {
  test("moves the current track, paused or not, and refreshes the player message", async () => {
    const h = await startPlayer(["Song A"]);
    await h.player.pause();
    expect(await seek(h.player, h.ctx, 42_000)).toEqual({ ok: true, key: "SEEKED" });
    expect(h.patches().at(-1)).toEqual({ position: 42_000 });
    expect(h.player.lastPosition).toBe(42_000);
    expect(h.player.paused).toBe(true);
    await waitUntil(() => h.updates.length > 0);
  });

  test("a point past the end is the end", async () => {
    const h = await startPlayer(["Song A"]);
    expect(await seek(h.player, h.ctx, 999_999)).toMatchObject({ ok: true });
    expect(h.patches().at(-1)).toEqual({ position: 180_000 });
  });

  test("a move Lavalink rejects is not reported as done", async () => {
    const h = await startPlayer(["Song A"]);
    h.fake.failWith = () => 500;
    await expect(seek(h.player, h.ctx, 42_000)).rejects.toThrow("Rejected by the test");
  });

  test("moves only the track the caller means, when it says which", async () => {
    const h = await startPlayer(["Song A", "Song B"]);
    const uri = h.player.queue.current?.info.uri;
    expect(await seek(h.player, h.ctx, 42_000, uri)).toMatchObject({ ok: true });
    const sent = h.patches().length;
    expect(await seek(h.player, h.ctx, 1000, h.player.queue.tracks[0]?.info.uri)).toEqual({ ok: false, key: "SEEK_TRACK_CHANGED" });
    expect(h.patches()).toHaveLength(sent);
  });

  test("refuses a live stream, a track that cannot be moved and an idle player", async () => {
    const h = await startPlayer(["Song A"]);
    const sent = h.patches().length;
    const { current } = h.player.queue;
    if (!current) throw new Error("nothing playing");
    current.info.isSeekable = false;
    expect(await seek(h.player, h.ctx, 1000)).toEqual({ ok: false, key: "SEEK_UNAVAILABLE" });
    Object.assign(current.info, { isSeekable: true, isStream: true });
    expect(await seek(h.player, h.ctx, 1000)).toEqual({ ok: false, key: "SEEK_UNAVAILABLE" });
    h.player.queue.current = null;
    expect(await seek(h.player, h.ctx, 1000)).toEqual({ ok: false, key: "NOTHING_PLAYING" });
    expect(h.patches()).toHaveLength(sent);
  });
});

// The fake's tracks have the slug of their title as their id.
const mixUrl = (id: string): string => `https://www.youtube.com/watch?v=${id}&list=RD${id}`;

describe("radio", () => {
  const titles = (h: Harness): string[] => h.player.queue.tracks.map((track) => track.info.title);

  test("adds the current song's mix behind the queue, as autoplay does, and turns autoplay on and loop off", async () => {
    const h = await startPlayer(["Song A", "Song B"]);
    h.fake.addPlaylist(mixUrl("song-a"), "Mix", ["Song A", "Song B", "Mix One", "Mix Two", "Mix Three"].map((title) => fakeTrack(title)));
    await h.player.setRepeatMode("queue");
    expect(await radio(h.player, h.ctx, { target: 2 })).toEqual({ ok: true, key: "RADIO_STARTED", args: ["Song A", 2] });
    expect(titles(h)).toEqual(["Song B", "Mix One", "Mix Two"]);
    expect(h.player.queue.tracks[1]?.userData).toMatchObject({ autoplay: true });
    expect(h.ctx.state.isAutoplay(GUILD)).toBe(true);
    expect(h.player.repeatMode).toBe("off");
    await waitUntil(() => h.updates.length === 1);
  });

  test("without a mix it says so and changes nothing", async () => {
    const h = await startPlayer(["Song A"]);
    expect(await radio(h.player, h.ctx, { target: 2 })).toEqual({ ok: false, key: "RADIO_UNAVAILABLE", args: ["Song A"] });
    expect(h.ctx.state.isAutoplay(GUILD)).toBe(false);
  });

  test("an idle player has no song to start from", async () => {
    const h = await startPlayer([]);
    expect(await radio(h.player, h.ctx, { target: 2 })).toEqual({ ok: false, key: "NOTHING_PLAYING" });
  });

  test("a song that ends while the mix loads is followed by it", async () => {
    const h = await startPlayer(["Song A"]);
    h.fake.addPlaylist(mixUrl("song-a"), "Mix", [fakeTrack("Mix One")]);
    const started = radio(h.player, h.ctx, { target: 2 });
    h.player.queue.current = null;
    expect((await started).key).toBe("RADIO_STARTED");
    expect(h.playingTitle()).toBe("Mix One");
  });

  test("playback stopped while the mix loads stays stopped", async () => {
    const h = await startPlayer(["Song A"]);
    h.fake.addPlaylist(mixUrl("song-a"), "Mix", [fakeTrack("Mix One")]);
    const started = radio(h.player, h.ctx, { target: 2 });
    await stop(h.player, h.ctx);
    expect(await started).toEqual({ ok: false, key: "NOTHING_PLAYING" });
    expect(h.playingTitle()).toBeUndefined();
  });

  test("a 24/7 stop while the mix loads keeps the music and autoplay off", async () => {
    const h = await startPlayer(["Song A"]);
    h.fake.addPlaylist(mixUrl("song-a"), "Mix", [fakeTrack("Mix One")]);
    const started = radio(h.player, h.ctx, { target: 2 });
    await stopInVoice(h.player, h.ctx);
    expect(await started).toEqual({ ok: false, key: "NOTHING_PLAYING" });
    expect(h.playingTitle()).toBeUndefined();
    expect(titles(h)).toEqual([]);
    expect(h.ctx.state.isAutoplay(GUILD)).toBe(false);
  });

  test("two at once queue each track once", async () => {
    const h = await startPlayer(["Song A"]);
    h.fake.addPlaylist(mixUrl("song-a"), "Mix", ["Mix One", "Mix Two"].map((title) => fakeTrack(title)));
    const results = await Promise.all([radio(h.player, h.ctx, { target: 2 }), radio(h.player, h.ctx, { target: 2 })]);
    expect(titles(h)).toEqual(["Mix One", "Mix Two"]);
    expect(results).toEqual([
      { ok: true, key: "RADIO_STARTED", args: ["Song A", 2] },
      { ok: true, key: "RADIO_STARTED", args: ["Song A", 0] },
    ]);
  });
});

describe("queuePage", () => {
  test("refuses an empty queue", async () => {
    const h = await startPlayer(["Song A"]);
    expect(queuePage(h.player, 1)).toEqual({ ok: false, key: "QUEUE_EMPTY" });
  });

  test("returns the requested page of upcoming tracks", async () => {
    const titles = Array.from({ length: 12 }, (_, i) => `Song ${String(i).padStart(2, "0")}`);
    const h = await startPlayer(titles);
    const result = queuePage(h.player, 2);
    if (!result.ok) throw new Error(result.key);
    expect(result.key).toBe("QUEUE_HEADER");
    expect(result.args).toEqual([11]);
    expect(result.page).toMatchObject({ currentPage: 2, totalPages: 2, startIndex: 9, endIndex: 11 });
    expect(result.page.items.map((t) => t.info.title)).toEqual(["Song 10", "Song 11"]);
  });
});

describe("nowPlaying", () => {
  test("is refused before the track has started", async () => {
    const h = await startPlayer(["Song A"], { started: false });
    expect(nowPlaying(h.player, h.ctx)).toEqual({ ok: false, key: "NOTHING_PLAYING" });
  });

  test("describes the playing track and player settings", async () => {
    const h = await startPlayer(["Song A", "Song B"]);
    h.ctx.state.setAutoplay(GUILD, true);
    await setVolume(h.player, h.ctx, 30);
    await h.player.setRepeatMode("track");

    const result = nowPlaying(h.player, h.ctx);
    if (!result.ok) throw new Error(result.key);
    expect(result.key).toBe("PLAYER_NOW_PLAYING");
    expect(result.snapshot.track.info.title).toBe("Song A");
    expect(result.snapshot).toMatchObject({ volume: 30, paused: false, repeatMode: "track", autoplay: true, queueLength: 1 });
  });
});

describe("filters", () => {
  const sentFilters = (h: Harness) => h.patches().at(-1)?.filters as Record<string, unknown> | undefined;
  const flatEq = Array.from({ length: 15 }, (_, band) => ({ band, gain: 0 }));

  test("without a player they answer NOTHING_PLAYING", async () => {
    const ctx: ActionContext = { state: new PlayerState(false), lifecycle: new PlayerLifecycle(() => Promise.resolve()) };
    expect(await applyEqPreset(undefined, ctx, "rock")).toEqual({ ok: false, key: "NOTHING_PLAYING" });
    expect(await toggleFilter(undefined, ctx, "nightcore")).toEqual({ ok: false, key: "NOTHING_PLAYING" });
    expect(await resetFilters(undefined, ctx)).toEqual({ ok: false, key: "NOTHING_PLAYING" });
  });

  test("toggleFilter turns an effect on, then off, and sends it to Lavalink each time", async () => {
    const h = await startPlayer(["Song A"]);
    expect(await toggleFilter(h.player, h.ctx, "nightcore")).toEqual({ ok: true, key: "FILTER_APPLIED", args: ["nightcore"] });
    expect(sentFilters(h)?.timescale).toEqual({ speed: 1.289999523162842, pitch: 1.289999523162842, rate: 0.9365999523162842 });
    expect(await toggleFilter(h.player, h.ctx, "nightcore")).toEqual({ ok: true, key: "FILTER_REMOVED", args: ["nightcore"] });
    expect(sentFilters(h)).not.toHaveProperty("timescale");
  });

  test("8d rotates at 0.2 Hz and lowpass, karaoke, tremolo and vibrato send their own filter", async () => {
    const h = await startPlayer(["Song A"]);
    await toggleFilter(h.player, h.ctx, "8d");
    expect(sentFilters(h)?.rotation).toEqual({ rotationHz: 0.2 });
    for (const [filter, sent] of [["lowpass", "lowPass"], ["karaoke", "karaoke"], ["tremolo", "tremolo"], ["vibrato", "vibrato"]] as const) {
      await toggleFilter(h.player, h.ctx, filter);
      expect(sentFilters(h)).toHaveProperty(sent);
    }
  });

  test("an EQ preset replaces the previous one, and picking it again flattens the EQ", async () => {
    const h = await startPlayer(["Song A"]);
    expect(await applyEqPreset(h.player, h.ctx, "rock")).toEqual({ ok: true, key: "FILTER_APPLIED", args: ["rock"] });
    expect(sentFilters(h)).toEqual({ equalizer: EQList.Rock });
    expect(await applyEqPreset(h.player, h.ctx, "bassboost")).toEqual({ ok: true, key: "FILTER_APPLIED", args: ["bassboost"] });
    expect(sentFilters(h)).toEqual({ equalizer: EQList.BassboostMedium });
    expect(await applyEqPreset(h.player, h.ctx, "bassboost")).toEqual({ ok: true, key: "FILTER_REMOVED", args: ["bassboost"] });
    expect(sentFilters(h)).toEqual({ equalizer: flatEq });
  });

  test("resetFilters drops every effect and the EQ preset", async () => {
    const h = await startPlayer(["Song A"]);
    await toggleFilter(h.player, h.ctx, "karaoke");
    await applyEqPreset(h.player, h.ctx, "pop");
    expect(await resetFilters(h.player, h.ctx)).toEqual({ ok: true, key: "FILTER_RESET" });
    const sent = sentFilters(h) ?? {};
    expect(sent).not.toHaveProperty("karaoke");
    expect(sent.equalizer ?? flatEq).toEqual(flatEq);
    // The preset is forgotten too, so picking it again applies it instead of clearing it.
    expect(await applyEqPreset(h.player, h.ctx, "pop")).toMatchObject({ key: "FILTER_APPLIED" });
  });

  test("each change schedules a player refresh", async () => {
    const h = await startPlayer(["Song A"]);
    await toggleFilter(h.player, h.ctx, "vibrato");
    await Bun.sleep(150);
    await applyEqPreset(h.player, h.ctx, "gaming");
    await Bun.sleep(150);
    await resetFilters(h.player, h.ctx);
    await Bun.sleep(150);
    expect(h.updates).toEqual([GUILD, GUILD, GUILD]);
  });
});
