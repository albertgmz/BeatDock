import { afterEach, describe, expect, jest, spyOn, test } from "bun:test";
import type { LavalinkNode, Player, Track } from "lavalink-client";
import { type FakeLavalink, type RecordedRequest, fakeTrack, startFakeLavalink } from "../testing/fakeLavalink.ts";
import { type FreezableProxy, startFreezableProxy } from "../testing/freezableProxy.ts";
import { createLavalink, type Lavalink } from "./manager.ts";

const USER = { id: "123456789012345678", username: "BeatDockTest" };
const VOICE = { token: "voice-token", endpoint: "voice.discord.test", sessionId: "voice-session" };
const TRACKS = [fakeTrack("First Song"), fakeTrack("Second Song")];

let lavalink: Lavalink | undefined;
let fake: FakeLavalink | undefined;
let proxy: FreezableProxy | undefined;

afterEach(async () => {
  await lavalink?.stop();
  proxy?.stop();
  proxy = undefined;
  await fake?.stop();
  fake = undefined;
  if (lavalink) await disposeNodes(lavalink);
  lavalink = undefined;
  jest.restoreAllMocks();
});

async function waitUntil(condition: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`condition not met within ${timeoutMs} ms`);
    await Bun.sleep(10);
  }
}

function isConnecting(node: LavalinkNode): boolean {
  try {
    return node.connectionStatus === "CONNECTING";
  } catch {
    return false;
  }
}

// stop() leaves the nodes to the exiting process; a test must not leak a reconnecting client into the next one.
async function disposeNodes(target: Lavalink): Promise<void> {
  const { nodes } = target.manager.nodeManager;
  await waitUntil(() => {
    for (const node of [...nodes.values()]) if (!isConnecting(node)) node.destroy();
    return nodes.size === 0;
  });
}

async function connectedLavalink(
  server: FakeLavalink,
  port = server.port,
  heartBeatInterval?: number,
  keepIdlePlayer?: (guildId: string) => boolean,
): Promise<Lavalink> {
  const target = await createLavalink(
    { lavalink: { mode: "local", host: "127.0.0.1", port, password: server.password }, publicNodeHostAllowlist: [] },
    { sendToShard: () => undefined, retryDelayMs: 50, keepIdlePlayer },
  );
  lavalink = target;
  const node = target.manager.nodeManager.nodes.get("main-node");
  if (node && heartBeatInterval !== undefined) node.options.heartBeatInterval = heartBeatInterval;
  const connected = new Promise<LavalinkNode>((resolve) => target.manager.nodeManager.once("connect", resolve));
  await target.start(USER);
  await connected;
  return target;
}

async function playingPlayer(target: Lavalink, guildId: string, query: string): Promise<{ player: Player; track: Track }> {
  const player = target.manager.createPlayer({ guildId, voiceChannelId: `vc-${guildId}`, volume: 60 });
  player.voice = { ...VOICE };
  const result = await player.search({ query, source: "ytsearch" }, { id: "u1" });
  const track = result.tracks[0];
  if (!target.manager.utils.isTrack(track)) throw new Error(`no fake track for ${query}`);
  const started = nextTrackStart(target, guildId);
  await player.play({ clientTrack: track });
  await started;
  return { player, track };
}

function nextTrackStart(target: Lavalink, guildId: string): Promise<void> {
  return new Promise((resolve) => {
    const listener = (player: Player): void => {
      if (player.guildId !== guildId) return;
      target.manager.off("trackStart", listener);
      resolve();
    };
    target.manager.on("trackStart", listener);
  });
}

function isTrackStart(payload: unknown, guildId: string): boolean {
  if (typeof payload !== "object" || payload === null) return false;
  const { type, guildId: target } = payload as Record<string, unknown>;
  return type === "TrackStartEvent" && target === guildId;
}

function patchesFor(server: FakeLavalink, sessionId: string, guildId: string): RecordedRequest[] {
  return server.requests.filter((r) => r.method === "PATCH" && r.path === `/v4/sessions/${sessionId}/players/${guildId}`);
}

function lines(spy: { mock: { calls: unknown[][] } }): string[] {
  return spy.mock.calls.map((args) => args.join(" "));
}

const mentions = (spy: Parameters<typeof lines>[0], text: string): boolean => lines(spy).some((line) => line.includes(text));

describe("player recovery after a Lavalink restart", () => {
  test("re-creates a playing player on the new session with track, position, pause, volume, voice and filters", async () => {
    fake = await startFakeLavalink({ sessionId: "before", tracks: TRACKS });
    const server = fake;
    const target = await connectedLavalink(server);
    const { player, track } = await playingPlayer(target, "g1", "First");
    await player.pause();
    await player.filterManager.setSpeed(1.25);
    server.sendEvent({ op: "playerUpdate", guildId: "g1", state: { time: Date.now(), position: 42_000, connected: true, ping: 5 } });
    await waitUntil(() => player.lastPosition === 42_000);

    await server.restart("after");
    await waitUntil(() => server.players.get("g1")?.track !== undefined && server.players.get("g1")?.filters.timescale !== undefined);

    const [recreate] = patchesFor(server, "after", "g1");
    expect(recreate?.body).toMatchObject({
      track: { encoded: track.encoded },
      position: 42_000,
      paused: true,
      volume: 60,
      voice: VOICE,
    });
    expect(server.players.get("g1")).toMatchObject({
      track: { encoded: track.encoded },
      paused: true,
      volume: 60,
      voice: VOICE,
      filters: { timescale: { speed: 1.25 } },
    });
  });

  test("re-creates the idle player of a 24/7 guild with its voice and volume but no track", async () => {
    fake = await startFakeLavalink({ sessionId: "before", tracks: TRACKS });
    const server = fake;
    const target = await connectedLavalink(server, server.port, undefined, (guildId) => guildId === "g1");
    const player = target.manager.createPlayer({ guildId: "g1", voiceChannelId: "vc-g1", volume: 60 });
    player.voice = { ...VOICE };

    await server.restart("after");
    await waitUntil(() => server.players.get("g1") !== undefined);

    const [recreate] = patchesFor(server, "after", "g1");
    expect(recreate?.body).toEqual({ paused: false, volume: 60, voice: VOICE });
    expect(server.players.get("g1")).toMatchObject({ track: null, volume: 60, voice: VOICE, state: { connected: true } });
  });

  test("re-creates players on the new session after a plain socket drop", async () => {
    fake = await startFakeLavalink({ sessionId: "before", tracks: TRACKS });
    const server = fake;
    const target = await connectedLavalink(server);
    const { track } = await playingPlayer(target, "g1", "First");

    server.dropSockets(4000);
    await waitUntil(() => server.sessionId !== "before" && server.players.get("g1")?.track?.encoded === track.encoded);

    const [recreate] = patchesFor(server, server.sessionId, "g1");
    expect(recreate?.body).toMatchObject({ track: { encoded: track.encoded }, volume: 60, voice: VOICE });
    expect(server.players.get("g1")).toMatchObject({ volume: 60, voice: VOICE });
  });
});

describe("player recovery after a Lavalink restart", () => {
  test("deletes the player from the previous session first, in case that session still plays", async () => {
    fake = await startFakeLavalink({ sessionId: "before", tracks: TRACKS });
    const server = fake;
    // The client's close never reaches Lavalink, so the old session outlives the heartbeat timeout.
    proxy = startFreezableProxy(server.port, { forwardClientClose: false });
    const paused = proxy;
    const target = await connectedLavalink(server, paused.port, 100);
    const { track } = await playingPlayer(target, "g1", "First");

    const disconnected = new Promise<void>((resolve) => target.manager.nodeManager.once("disconnect", () => resolve()));
    paused.freeze();
    await disconnected;
    paused.thaw();
    await waitUntil(() => server.sessionId !== "before" && server.players.get("g1")?.track?.encoded === track.encoded);

    expect(server.sessions.get("before")?.has("g1")).toBe(false);
    const calls = server.requests.map((r) => `${r.method} ${r.path}`);
    const removed = calls.indexOf("DELETE /v4/sessions/before/players/g1");
    expect(removed).toBeGreaterThanOrEqual(0);
    expect(removed).toBeLessThan(calls.indexOf(`PATCH /v4/sessions/${server.sessionId}/players/g1`));
  });

  test("keeps a paused player paused, on the client and on Lavalink, after the recovered track starts", async () => {
    fake = await startFakeLavalink({ sessionId: "before", tracks: TRACKS });
    const server = fake;
    const target = await connectedLavalink(server);
    const { player } = await playingPlayer(target, "g1", "First");
    await player.pause();

    const restarted = nextTrackStart(target, "g1");
    await server.restart("after");
    await restarted;
    await Bun.sleep(20);

    expect(player.paused).toBe(true);
    expect(player.playing).toBe(false);
    expect(server.players.get("g1")?.paused).toBe(true);
  });

  test("does not pause a different track that starts before the recovered one", async () => {
    fake = await startFakeLavalink({ sessionId: "before", tracks: TRACKS });
    const server = fake;
    const target = await connectedLavalink(server);
    const { player } = await playingPlayer(target, "g1", "First");
    const [other] = (await player.search({ query: "Second", source: "ytsearch" }, { id: "u1" })).tracks;
    if (!target.manager.utils.isTrack(other)) throw new Error("no fake track for Second");
    await player.pause();
    // The user plays another track just as the recovered track's start event comes in.
    const userPlays = (_node: LavalinkNode, payload: unknown): void => {
      if (server.sessionId !== "after" || !isTrackStart(payload, "g1")) return;
      target.manager.nodeManager.off("raw", userPlays);
      void player.play({ clientTrack: other, paused: false });
    };
    target.manager.nodeManager.on("raw", userPlays);
    const states: { title: string | undefined; paused: boolean; playing: boolean }[] = [];
    target.manager.on("trackStart", (started, track) => {
      if (started.guildId === "g1") states.push({ title: track?.info.title, paused: started.paused, playing: started.playing });
    });

    await server.restart("after");
    await waitUntil(() => states.length === 2);

    expect(states).toEqual([
      { title: "Second Song", paused: false, playing: true },
      { title: "Second Song", paused: false, playing: true },
    ]);
    expect(server.players.get("g1")).toMatchObject({ track: { info: { title: "Second Song" } }, paused: false });
  });
});

describe("player recovery after a Lavalink restart", () => {
  test("leaves players without a current track alone", async () => {
    fake = await startFakeLavalink({ sessionId: "before", tracks: TRACKS });
    const server = fake;
    const target = await connectedLavalink(server);
    await playingPlayer(target, "g1", "First");
    target.manager.createPlayer({ guildId: "idle", voiceChannelId: "vc-idle" }).voice = { ...VOICE };

    await server.restart("after");
    await waitUntil(() => server.players.has("g1"));
    await Bun.sleep(50);

    expect(patchesFor(server, "after", "idle")).toEqual([]);
  });

  test("logs each recovered player and keeps going when one fails", async () => {
    fake = await startFakeLavalink({ sessionId: "before", tracks: TRACKS });
    const server = fake;
    const target = await connectedLavalink(server);
    const broken = await playingPlayer(target, "broken", "First");
    await playingPlayer(target, "fine", "Second");
    broken.player.queue.current = { ...broken.track, encoded: "not-a-track" };
    const info = spyOn(console, "log").mockImplementation(() => undefined);
    const warn = spyOn(console, "warn").mockImplementation(() => undefined);

    await server.restart("after");
    await waitUntil(() => mentions(warn, "broken"));
    await waitUntil(() => server.players.get("fine")?.track?.info.title === "Second Song");
    await waitUntil(() => mentions(info, "Recovered player"));

    expect(lines(info).filter((line) => line.includes("Recovered player"))).toHaveLength(1);
    expect(lines(info).some((line) => line.includes("fine"))).toBe(true);
    expect(lines(warn).filter((line) => line.includes("Could not recover player"))).toHaveLength(1);
  });
});
