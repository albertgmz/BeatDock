import { afterEach, describe, expect, spyOn, test } from "bun:test";
import type { LavalinkNode, Player } from "lavalink-client";
import { logger } from "../logger.ts";
import { type FakeLavalink, fakeTrack, startFakeLavalink } from "../testing/fakeLavalink.ts";
import { waitUntil } from "../testing/playerHarness.ts";
import { createLavalink, type Lavalink } from "./manager.ts";

const PLUGIN = { name: "sponsorblock-plugin", version: "a2927b3" };
const CATEGORIES = ["sponsor", "selfpromo", "interaction", "music_offtopic"];

let fake: FakeLavalink | undefined;
let lavalink: Lavalink | undefined;

afterEach(async () => {
  await lavalink?.stop();
  for (const node of [...(lavalink?.manager.nodeManager.nodes.values() ?? [])]) node.destroy();
  await fake?.stop();
  lavalink = undefined;
  fake = undefined;
});

async function connect(options: { sponsorBlock: boolean; plugins?: { name: string; version: string }[] }) {
  fake = await startFakeLavalink({ sessionId: "before", tracks: [fakeTrack("Song")], plugins: options.plugins ?? [PLUGIN] });
  const { port, password } = fake;
  const config = { lavalink: { mode: "local" as const, host: "127.0.0.1", port, password }, publicNodeHostAllowlist: [], sponsorBlock: options.sponsorBlock };
  lavalink = await createLavalink(config, { sendToShard: () => undefined, retryDelayMs: 50 });
  const { nodeManager } = lavalink.manager;
  const connected = new Promise<LavalinkNode>((resolve) => nodeManager.once("connect", resolve));
  await lavalink.start({ id: "123456789012345678", username: "BeatDockTest" });
  await connected;
  return { fake, player: lavalink.manager.createPlayer({ guildId: "g1", voiceChannelId: "v1" }) };
}

async function playSong(player: Player): Promise<void> {
  const { tracks } = await player.search({ query: "Song" }, { id: "u1" });
  await player.queue.add(tracks);
  const started = new Promise((resolve) => player.LavalinkManager.once("trackStart", resolve));
  await player.play();
  await started;
}

// What a session was asked about its player, in order: "PUT …/categories", "PATCH …".
const playerCalls = (server: FakeLavalink, session: string): string[] =>
  server.requests
    .filter(({ method, path }) => path.startsWith(`/v4/sessions/${session}/players/g1`) && method !== "DELETE")
    .map(({ method, path }) => `${method} ${path.slice(`/v4/sessions/${session}/players/g1`.length)}`);

describe("SponsorBlock", () => {
  test("a new player asks for the categories before its first song", async () => {
    const { fake, player } = await connect({ sponsorBlock: true });
    await playSong(player);
    expect(playerCalls(fake, "before")).toEqual(["PUT /sponsorblock/categories", "PATCH "]);
    expect(fake.requests.find(({ method }) => method === "PUT")?.body).toEqual(CATEGORIES);
  });

  test("off: nothing is asked", async () => {
    const { fake, player } = await connect({ sponsorBlock: false });
    await playSong(player);
    expect(playerCalls(fake, "before")).toEqual(["PATCH "]);
  });

  test("after a Lavalink restart it is asked again before the song goes on", async () => {
    const { fake, player } = await connect({ sponsorBlock: true });
    await playSong(player);
    await fake.restart("after");
    await waitUntil(() => fake.players.get("g1")?.track?.info.title === "Song");
    expect(playerCalls(fake, "after").slice(0, 2)).toEqual(["PUT /sponsorblock/categories", "PATCH "]);
  });

  test("after a Lavalink restart an idle player asks again too, for its next song", async () => {
    const { fake } = await connect({ sponsorBlock: true });
    await fake.restart("after");
    await waitUntil(() => playerCalls(fake, "after").length > 0);
    expect(playerCalls(fake, "after")).toEqual(["PUT /sponsorblock/categories"]);
  });

  test("a node without the plugin is a warning, and the song plays", async () => {
    const warn = spyOn(logger, "warn").mockImplementation(() => undefined);
    try {
      const { fake, player } = await connect({ sponsorBlock: true, plugins: [] });
      await playSong(player);
      expect(fake.players.get("g1")?.track?.info.title).toBe("Song");
      expect(warn.mock.calls.map(String).filter((line) => line.startsWith("SponsorBlock"))).toHaveLength(1);
    } finally {
      warn.mockRestore();
    }
  });
});
