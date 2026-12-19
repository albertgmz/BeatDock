import { afterEach, describe, expect, jest, spyOn, test } from "bun:test";
import type { LavalinkNode, Player, Track } from "lavalink-client";
import { type FakeLavalink, type RecordedRequest, fakeTrack, startFakeLavalink } from "../testing/fakeLavalink.ts";
import { createLavalink, type Lavalink } from "./manager.ts";

const USER = { id: "123456789012345678", username: "BeatDockTest" };
const VOICE = { token: "voice-token", endpoint: "voice.discord.test", sessionId: "voice-session" };
const TRACKS = [fakeTrack("First Song"), fakeTrack("Second Song")];

let lavalink: Lavalink | undefined;
let fake: FakeLavalink | undefined;

afterEach(async () => {
  lavalink?.stop();
  lavalink = undefined;
  await fake?.stop();
  fake = undefined;
  jest.restoreAllMocks();
});

async function waitUntil(condition: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`condition not met within ${timeoutMs} ms`);
    await Bun.sleep(10);
  }
}

async function connectedLavalink(server: FakeLavalink): Promise<Lavalink> {
  const target = await createLavalink(
    { lavalink: { mode: "local", host: "127.0.0.1", port: server.port, password: server.password }, publicNodeHostAllowlist: [] },
    { sendToShard: () => undefined, retryDelayMs: 50 },
  );
  lavalink = target;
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
  await player.play({ clientTrack: track });
  return { player, track };
}

function patchesFor(server: FakeLavalink, sessionId: string, guildId: string): RecordedRequest[] {
  return server.requests.filter((r) => r.method === "PATCH" && r.path === `/v4/sessions/${sessionId}/players/${guildId}`);
}

function lines(spy: { mock: { calls: unknown[][] } }): string[] {
  return spy.mock.calls.map((args) => args.join(" "));
}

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
    await waitUntil(() => lines(warn).some((line) => line.includes("broken")));
    await waitUntil(() => server.players.get("fine")?.track?.info.title === "Second Song");

    expect(lines(info).filter((line) => line.includes("Recovered player"))).toHaveLength(1);
    expect(lines(info).some((line) => line.includes("fine"))).toBe(true);
    expect(lines(warn).filter((line) => line.includes("Could not recover player"))).toHaveLength(1);
  });
});
