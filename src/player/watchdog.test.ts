import { afterEach, describe, expect, jest, spyOn, test } from "bun:test";
import type { Player, Track } from "lavalink-client";
import { type FakeLavalink, fakeTrack, startFakeLavalink } from "../testing/fakeLavalink.ts";
import { GUILD, type PlayerHarness, startPlayerHarness, VOICE, waitUntil } from "../testing/playerHarness.ts";
import { registerPlayerEvents } from "./events.ts";
import { logger } from "../logger.ts";
import { FailureTracker } from "./failures.ts";
import { holdTracks } from "./hold.ts";
import { createWatchdog, type Watchdog } from "./watchdog.ts";

const INTERVAL_MS = 1000;
const STUCK_MS = 3000;
const FROZEN_AT = 30_000;
// A second guild, frozen too: the watchdog acting on it proves a tick ran.
const CONTROL = "555555555555555555";
const TEXT = "333333333333333333";
const USER = "444444444444444444";

let harness: PlayerHarness | undefined;
let secondFake: FakeLavalink | undefined;
let watchdog: Watchdog | undefined;
let clock = 0;

afterEach(async () => {
  watchdog?.stop();
  watchdog = undefined;
  await harness?.close();
  harness = undefined;
  await secondFake?.stop();
  secondFake = undefined;
  jest.restoreAllMocks();
});

// The watchdog's Lavalink calls for a guild since a request index: "seek <position>" or "replay <position>".
function actionsSince(fake: FakeLavalink, start: number, guildId = GUILD): string[] {
  return fake.requests.slice(start).flatMap(({ method, path, body }) => {
    if (method !== "PATCH" || !path.endsWith(`/players/${guildId}`)) return [];
    if (typeof body !== "object" || body === null || !("position" in body)) return [];
    return [`${"track" in body ? "replay" : "seek"} ${String(body.position)}`];
  });
}

// On-time ticks covering the given time.
function advance(ms: number): void {
  for (let elapsed = 0; elapsed < ms; elapsed += INTERVAL_MS) {
    clock += INTERVAL_MS;
    watchdog?.tick();
  }
}

// From a fresh freeze: the first tick starts watching, the first step runs once STUCK_MS have passed.
const UNTIL_FIRST_STEP = STUCK_MS + INTERVAL_MS;

async function freeze(player: Player, fake: FakeLavalink, connected = true): Promise<void> {
  fake.sendPlayerUpdate(player.guildId, FROZEN_AT, connected);
  await waitUntil(() => player.lastPosition === FROZEN_AT && player.connected === connected);
}

// Lavalink reports the position moving by one interval of playback before every tick.
async function playOn(player: Player, fake: FakeLavalink, ms: number): Promise<void> {
  for (let elapsed = 0; elapsed < ms; elapsed += INTERVAL_MS) {
    const position = player.lastPosition + INTERVAL_MS;
    fake.sendPlayerUpdate(player.guildId, position);
    await waitUntil(() => player.lastPosition === position);
    advance(INTERVAL_MS);
  }
}

// /play in a guild: a new player on the given node, or the harness's.
async function playIn(target: PlayerHarness, guildId: string, node?: string): Promise<Player> {
  const player = target.ctx.lavalink.manager.createPlayer({ guildId, voiceChannelId: VOICE, textChannelId: TEXT, node });
  const result = await player.search({ query: "Stuck Song" }, { id: USER });
  await player.queue.add(result.tracks);
  await player.play();
  await waitUntil(() => player.playing);
  return player;
}

async function setup({ connected = true } = {}) {
  const started = await startPlayerHarness(["Stuck Song"]);
  harness = started;
  const { fake, player } = started;
  await freeze(player, fake, connected);
  const notices: string[] = [];
  const alone = new Set<string>();
  clock = 0;
  watchdog = createWatchdog(
    started.ctx.lavalink.manager,
    {
      notify: (guildId, key) => {
        notices.push(`${guildId} ${key}`);
        return Promise.resolve();
      },
      isAlone: (guildId) => alone.has(guildId),
    },
    { intervalMs: INTERVAL_MS, stuckMs: STUCK_MS, now: () => clock },
  );
  const start = fake.requests.length;
  return { harness: started, fake, player, notices, alone, actions: (from = start, guildId = GUILD) => actionsSince(fake, from, guildId) };
}

// The control guild on the harness's node, frozen.
async function frozenControl(target: PlayerHarness): Promise<() => string[]> {
  const player = await playIn(target, CONTROL);
  const start = target.fake.requests.length;
  await freeze(player, target.fake);
  return () => actionsSince(target.fake, start, CONTROL);
}

// The control guild on a second Lavalink node, frozen.
async function frozenControlOnSecondNode(target: PlayerHarness): Promise<() => string[]> {
  const fake = await startFakeLavalink({ tracks: [fakeTrack("Stuck Song")] });
  secondFake = fake;
  const { manager } = target.ctx.lavalink;
  const node = manager.nodeManager.createNode({ host: "127.0.0.1", port: fake.port, authorization: fake.password, id: "second" });
  const connected = new Promise((resolve) => manager.nodeManager.once("connect", resolve));
  void node.connect();
  await connected;
  const player = await playIn(target, CONTROL, "second");
  const start = fake.requests.length;
  await freeze(player, fake);
  return () => actionsSince(fake, start, CONTROL);
}

describe("createWatchdog in an empty channel", () => {
  test("leaves a bot alone in its channel in peace, and gives it a full window once someone joins", async () => {
    const { harness: started, notices, actions, alone } = await setup();
    const control = await frozenControl(started);
    alone.add(GUILD);
    advance(UNTIL_FIRST_STEP);
    await waitUntil(() => control().length === 1);
    expect(actions()).toEqual([]);
    expect(notices).toEqual([]);
    alone.delete(GUILD);
    advance(STUCK_MS);
    await waitUntil(() => control().length === 2);
    expect(actions()).toEqual([]);
    advance(INTERVAL_MS);
    await waitUntil(() => actions().length === 1);
    expect(actions()).toEqual([`seek ${FROZEN_AT}`]);
  });

  test.each([false, true])("plays the track Lavalink dropped meanwhile as soon as someone joins (a stream: %p)", async (isStream) => {
    const { harness: started, fake, player, actions, alone } = await setup();
    if (player.queue.current) player.queue.current.info.isStream = isStream;
    const { manager } = started.ctx.lavalink;
    holdTracks(manager);
    alone.add(GUILD);
    const ended = new Promise((resolve) => manager.once("trackEnd", resolve));
    fake.sendEvent({ op: "event", type: "TrackEndEvent", guildId: GUILD, track: fake.players.get(GUILD)?.track, reason: "cleanup" });
    await ended;
    advance(UNTIL_FIRST_STEP);
    expect(actions()).toEqual([]);
    alone.delete(GUILD);
    advance(INTERVAL_MS);
    await waitUntil(() => actions().length === 1);
    expect(actions()).toEqual([`replay ${FROZEN_AT}`]);
  });

  test("keeps a track Lavalink drops just after someone joined, before the first audio", async () => {
    const { harness: started, fake, player, actions } = await setup();
    const { manager } = started.ctx.lavalink;
    holdTracks(manager);
    const ended = new Promise((resolve) => manager.once("trackEnd", resolve));
    fake.sendEvent({ op: "event", type: "TrackEndEvent", guildId: GUILD, track: fake.players.get(GUILD)?.track, reason: "cleanup" });
    await ended;
    expect(player.queue.current).not.toBeNull();
    advance(INTERVAL_MS);
    await waitUntil(() => actions().length === 1);
    expect(actions()).toEqual([`replay ${FROZEN_AT}`]);
  });
});

describe("createWatchdog", () => {
  test("seeks in place, then replays from the last good position, then gives up with one notice", async () => {
    const { notices, actions } = await setup();
    advance(UNTIL_FIRST_STEP);
    await waitUntil(() => actions().length === 1);
    advance(STUCK_MS);
    await waitUntil(() => actions().length === 2);
    advance(STUCK_MS);
    await waitUntil(() => notices.length === 1);
    expect(actions()).toEqual([`seek ${FROZEN_AT}`, `replay ${FROZEN_AT}`]);
    expect(notices).toEqual([`${GUILD} PLAYBACK_STUCK`]);

    advance(STUCK_MS * 3);
    expect(actions()).toEqual([`seek ${FROZEN_AT}`, `replay ${FROZEN_AT}`]);
    expect(notices).toHaveLength(1);
  });

  test("a position jump caused by its own seek does not restart the escalation", async () => {
    const { fake, player, notices, actions } = await setup();
    advance(UNTIL_FIRST_STEP);
    await waitUntil(() => actions().length === 1);
    // Lavalink lands the seek a little further on, then freezes again.
    fake.sendPlayerUpdate(GUILD, FROZEN_AT + 400);
    await waitUntil(() => player.lastPosition === FROZEN_AT + 400);
    // The jump counts as the last movement, so the next step is a full window after it.
    advance(UNTIL_FIRST_STEP);
    await waitUntil(() => actions().length === 2);
    advance(STUCK_MS);
    await waitUntil(() => notices.length === 1);
    expect(actions()).toEqual([`seek ${FROZEN_AT}`, `replay ${FROZEN_AT + 400}`]);
  });

  test("real progress after giving up starts the escalation over", async () => {
    const { fake, player, notices, actions } = await setup();
    advance(UNTIL_FIRST_STEP + STUCK_MS * 2);
    await waitUntil(() => notices.length === 1);
    await playOn(player, fake, STUCK_MS + INTERVAL_MS);
    advance(UNTIL_FIRST_STEP);
    await waitUntil(() => actions().length === 3);
    advance(STUCK_MS);
    await waitUntil(() => actions().length === 4);
    advance(STUCK_MS);
    await waitUntil(() => notices.length === 2);
    expect(actions().map((action) => action.split(" ")[0])).toEqual(["seek", "replay", "seek", "replay"]);
  });

  test("leaves a player whose position keeps moving alone", async () => {
    const { harness: target, fake, player, notices, actions } = await setup();
    const control = await frozenControl(target);
    await playOn(player, fake, STUCK_MS * 4);
    await waitUntil(() => control().length === 2);
    expect(actions()).toEqual([]);
    expect(notices.filter((notice) => notice.startsWith(GUILD))).toEqual([]);
  });

  test("ignores a paused player, even right after it resumes", async () => {
    const { harness: target, player, notices, actions } = await setup();
    const control = await frozenControl(target);
    await player.pause();
    advance(STUCK_MS * 4);
    await player.resume();
    advance(INTERVAL_MS);
    await waitUntil(() => control().length === 2);
    expect(actions()).toEqual([]);
    expect(notices.filter((notice) => notice.startsWith(GUILD))).toEqual([]);
  });
});

describe("createWatchdog", () => {
  test("leaves players on a disconnected node to the reconnect", async () => {
    const { harness: target, fake, player, notices } = await setup();
    const control = await frozenControlOnSecondNode(target);
    const connect = spyOn(player, "connect");
    const seek = spyOn(player, "seek");
    player.node.options.retryDelay = 60_000;
    await fake.stop();
    await waitUntil(() => !player.node.connected);
    // lavalink-client can still mark the player as playing while its node is down.
    player.playing = true;
    advance(STUCK_MS * 4);
    await waitUntil(() => control().length === 2);
    expect(notices.filter((notice) => notice.startsWith(GUILD))).toEqual([]);
    expect(connect).not.toHaveBeenCalled();
    expect(seek).not.toHaveBeenCalled();
  });

  test("rejoins voice first when Lavalink lost the voice connection", async () => {
    const { player, actions } = await setup({ connected: false });
    const connect = spyOn(player, "connect");
    advance(UNTIL_FIRST_STEP);
    await waitUntil(() => connect.mock.calls.length === 1);
    expect(actions()).toEqual([]);
  });

  test("never rejoins a player whose voice channel was cleared", async () => {
    const { harness: target, player, notices, actions } = await setup({ connected: false });
    const control = await frozenControl(target);
    const connect = spyOn(player, "connect");
    await player.disconnect();
    advance(STUCK_MS * 4);
    await waitUntil(() => control().length === 2);
    expect(connect).not.toHaveBeenCalled();
    expect(actions()).toEqual([]);
    expect(notices.filter((notice) => notice.startsWith(GUILD))).toEqual([]);
  });

  test("a tick more than an interval late does nothing; the next on-time tick does", async () => {
    const { player, actions } = await setup();
    const seek = spyOn(player, "seek");
    advance(STUCK_MS);
    clock += INTERVAL_MS * 2 + 1;
    watchdog?.tick();
    expect(seek).not.toHaveBeenCalled();
    advance(INTERVAL_MS);
    expect(seek).toHaveBeenCalledTimes(1);
    await waitUntil(() => actions().length === 1);
    expect(actions()).toEqual([`seek ${FROZEN_AT}`]);
  });
});

describe("createWatchdog", () => {
  test("forgets a destroyed player: it is never rejoined and a new player starts from the first step", async () => {
    const { harness: target, fake, player, actions } = await setup({ connected: false });
    const connect = spyOn(player, "connect");
    advance(UNTIL_FIRST_STEP);
    expect(connect).toHaveBeenCalledTimes(1);
    await player.destroy();
    const again = await playIn(target, GUILD);
    const start = fake.requests.length;
    await freeze(again, fake);
    advance(UNTIL_FIRST_STEP);
    await waitUntil(() => actions(start).length === 1);
    expect(actions(start)).toEqual([`seek ${FROZEN_AT}`]);
    expect(connect).toHaveBeenCalledTimes(1);
  });

  test("its replay restarts the same play: the history records the track once", async () => {
    const { harness: target, actions } = await setup();
    const played = recordPlays(target);
    advance(UNTIL_FIRST_STEP);
    await waitUntil(() => actions().length === 1);
    const restarted = new Promise((resolve) => target.ctx.lavalink.manager.once("trackStart", resolve));
    advance(STUCK_MS);
    await restarted;
    expect(actions()).toEqual([`seek ${FROZEN_AT}`, `replay ${FROZEN_AT}`]);
    expect(played).toEqual([]);
  });

  test("a replay Lavalink rejects is logged as failed and the next start of the track is recorded", async () => {
    const { harness: target, fake, player, actions } = await setup();
    const played = recordPlays(target);
    const warn = spyOn(logger, "warn");
    advance(UNTIL_FIRST_STEP);
    await waitUntil(() => warn.mock.calls.length === 1);
    fake.failWith = ({ method }) => (method === "PATCH" ? 400 : undefined);
    advance(STUCK_MS);
    await waitUntil(() => warn.mock.calls.length === 2);
    fake.failWith = undefined;
    expect(actions()).toEqual([`seek ${FROZEN_AT}`, `replay ${FROZEN_AT}`]);
    expect(String(warn.mock.calls[1]?.[0])).toContain("recovery failed");

    // Lavalink starts the track again, as a loop would.
    const started = new Promise((resolve) => target.ctx.lavalink.manager.once("trackStart", resolve));
    fake.sendEvent({ op: "event", type: "TrackStartEvent", guildId: GUILD, track: fake.players.get(GUILD)?.track });
    await started;
    expect(player.queue.current?.info.title).toBe("Stuck Song");
    expect(played).toEqual([`${GUILD}:Stuck Song`]);
  });
});

// Wires the playback history the way the bot does; returns what it recorded.
function recordPlays(target: PlayerHarness): string[] {
  const played: string[] = [];
  registerPlayerEvents(target.ctx.lavalink.manager, {
    state: target.ctx.state,
    lifecycle: target.ctx.lifecycle,
    failures: new FailureTracker(),
    notify: () => Promise.resolve(),
    updatePresence: () => undefined,
    cleanupGuild: () => undefined,
    recordPlayed: (guildId: string, track: Track) => played.push(`${guildId}:${track.info.title}`),
    isAlwaysOn: () => false,
    isConfigOutdated: () => false,
    idleDestroyMs: 30_000,
  });
  return played;
}
