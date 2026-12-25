import { afterEach, describe, expect, test } from "bun:test";
import { GUILD, type PlayerHarness, startPlayerHarness, waitUntil } from "../testing/playerHarness.ts";
import { jumpTo, skip, stopInVoice } from "./actions.ts";
import { holdTracks, wakeTrack } from "./hold.ts";

const HELD_AT = 42_000;

let harness: PlayerHarness | undefined;

afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

// Lavalink has dropped the first of three tracks because nobody took audio from it.
async function dropped({ alone = true } = {}) {
  const started = await startPlayerHarness(["One", "Two", "Three"]);
  harness = started;
  const { ctx, fake, player } = started;
  holdTracks(ctx.lavalink.manager, () => alone);
  fake.sendPlayerUpdate(GUILD, HELD_AT);
  await waitUntil(() => player.lastPosition === HELD_AT);
  const state = fake.players.get(GUILD);
  if (!state) throw new Error("no player");
  const { track } = state;
  state.track = null;
  const ended = new Promise((resolve) => ctx.lavalink.manager.once("trackEnd", resolve));
  fake.sendEvent({ op: "event", type: "TrackEndEvent", guildId: GUILD, track, reason: "cleanup" });
  await ended;
  return { ...started, playing: () => fake.players.get(GUILD)?.track?.info.title };
}

describe("a track Lavalink drops", () => {
  test("stays the current one while the bot is alone, and goes back to Lavalink where it was", async () => {
    const { fake, player, playing } = await dropped();
    expect(player.queue.current?.info.title).toBe("One");
    expect(player.queue.tracks).toHaveLength(2);
    expect(playing()).toBeUndefined();
    await wakeTrack(player);
    expect(playing()).toBe("One");
    expect(fake.requests.at(-1)?.body).toMatchObject({ position: HELD_AT });
    const sent = fake.requests.length;
    await wakeTrack(player);
    expect(fake.requests).toHaveLength(sent);
  });

  test("gives way to the next one when the bot is not alone", async () => {
    const { playing } = await dropped({ alone: false });
    await waitUntil(() => playing() === "Two");
  });
});

describe("a held track", () => {
  test("can be skipped", async () => {
    const { ctx, player, playing } = await dropped();
    expect(await skip(player, ctx)).toMatchObject({ ok: true });
    await waitUntil(() => playing() === "Two");
    expect(player.queue.tracks).toHaveLength(1);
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
