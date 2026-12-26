import { afterEach, describe, expect, test } from "bun:test";
import { GUILD, type PlayerHarness, startPlayerHarness, waitUntil } from "../testing/playerHarness.ts";
import { jumpTo, seek, skip, stopInVoice } from "./actions.ts";
import { holdTracks, wakeTrack } from "./hold.ts";

const HELD_AT = 42_000;

let harness: PlayerHarness | undefined;

afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

// Lavalink has dropped the first of three tracks because nobody took audio from it.
async function dropped() {
  const started = await startPlayerHarness(["One", "Two", "Three"]);
  harness = started;
  const { ctx, fake, player } = started;
  holdTracks(ctx.lavalink.manager);
  fake.sendPlayerUpdate(GUILD, HELD_AT);
  await waitUntil(() => player.lastPosition === HELD_AT);
  const state = fake.players.get(GUILD);
  if (!state) throw new Error("no player");
  const { track } = state;
  player.lastPositionChange = Date.now() - 60_000;
  state.track = null;
  const ended = new Promise((resolve) => ctx.lavalink.manager.once("trackEnd", resolve));
  fake.sendEvent({ op: "event", type: "TrackEndEvent", guildId: GUILD, track, reason: "cleanup" });
  await ended;
  return { ...started, playing: () => fake.players.get(GUILD)?.track?.info.title };
}

describe("a track Lavalink drops", () => {
  test("stays the current one, and goes back to Lavalink where it was", async () => {
    const { fake, player, playing } = await dropped();
    expect(player.queue.current?.info.title).toBe("One");
    expect(player.queue.tracks).toHaveLength(2);
    expect(player.position).toBe(HELD_AT);
    expect(playing()).toBeUndefined();
    await wakeTrack(player);
    expect(playing()).toBe("One");
    expect(fake.requests.at(-1)?.body).toMatchObject({ position: HELD_AT });
    const sent = fake.requests.length;
    await wakeTrack(player);
    expect(fake.requests).toHaveLength(sent);
  });

  test("is still held when Lavalink fails to take it back", async () => {
    const { fake, player, playing } = await dropped();
    fake.failWith = () => 500;
    let failed = false;
    await wakeTrack(player).catch(() => (failed = true));
    expect(failed).toBe(true);
    fake.failWith = undefined;
    await wakeTrack(player);
    expect(playing()).toBe("One");
  });
});

describe("a held track", () => {
  test("can be skipped", async () => {
    const { ctx, player, playing } = await dropped();
    expect(await skip(player, ctx)).toMatchObject({ ok: true });
    await waitUntil(() => playing() === "Two");
    expect(player.queue.tracks).toHaveLength(1);
  });

  test("stays paused and held when there is nothing to skip to", async () => {
    const { ctx, player, playing } = await dropped();
    await player.queue.splice(0, 2);
    await player.pause();
    expect(await skip(player, ctx)).toMatchObject({ ok: false, key: "QUEUE_EMPTY" });
    expect(playing()).toBeUndefined();
    expect(player.paused).toBe(true);
  });

  test("can be moved, and waits at the new point", async () => {
    const { ctx, fake, player, playing } = await dropped();
    const sent = fake.requests.length;
    expect(await seek(player, ctx, 90_000)).toMatchObject({ ok: true });
    expect(fake.requests).toHaveLength(sent);
    expect(player.position).toBe(90_000);
    await wakeTrack(player);
    expect(playing()).toBe("One");
    expect(fake.requests.at(-1)?.body).toMatchObject({ position: 90_000 });
  });

  test("can be left for a later one", async () => {
    const { ctx, player, playing } = await dropped();
    expect(await jumpTo(player, ctx, 1)).toMatchObject({ ok: true });
    await waitUntil(() => playing() === "Three");
  });

  test("can be stopped in 24/7 mode", async () => {
    const { ctx, player } = await dropped();
    expect(await stopInVoice(player, ctx)).toMatchObject({ ok: true });
    await waitUntil(() => player.queue.current === null);
  });
});
