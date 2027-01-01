// A real lavalink-client player on the fake node plus the context commands and buttons receive.
import { LavalinkManager, type LavalinkNode, type Player } from "lavalink-client";
import { openDatabase } from "../db.ts";
import { translator } from "../discord/text.ts";
import { PlayerLifecycle } from "../player/lifecycle.ts";
import { PlayerState } from "../player/state.ts";
import { type GuildSettingsStore, openGuildSettings } from "../settings/store.ts";
import { type FakeLavalink, fakeTrack, startFakeLavalink } from "./fakeLavalink.ts";

export const GUILD = "111111111111111111";
export const VOICE = "222222222222222222";

export interface PlayerHarness {
  fake: FakeLavalink;
  player: Player;
  ctx: {
    t: ReturnType<typeof translator>;
    lavalink: { manager: LavalinkManager; isAvailable: () => boolean };
    state: PlayerState;
    lifecycle: PlayerLifecycle;
    settings: GuildSettingsStore;
    config: { voteSkip: boolean };
  };
  close(): Promise<void>;
}

export async function waitUntil(condition: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !condition(); i++) await Bun.sleep(5);
  if (!condition()) throw new Error("condition not met in time");
}

// Every track is by "Fake Artist"; the first title plays, the rest are queued. With idle, nothing is queued.
export async function startPlayerHarness(titles: string[], { idle = false } = {}): Promise<PlayerHarness> {
  const fake = await startFakeLavalink({ tracks: titles.map((title) => fakeTrack(title)) });
  const manager = new LavalinkManager({
    nodes: [{ host: "127.0.0.1", port: fake.port, authorization: fake.password, id: "fake", retryDelay: 50 }],
    sendToShard: () => undefined,
    autoSkip: true,
  });
  const connected = new Promise<LavalinkNode>((resolve) => manager.nodeManager.once("connect", resolve));
  await manager.init({ id: "123456789012345678", username: "BeatDockTest" });
  await connected;

  const player = manager.createPlayer({ guildId: GUILD, voiceChannelId: VOICE, textChannelId: "333333333333333333" });
  if (titles.length > 0 && !idle) {
    const result = await player.search({ query: "Fake Artist" }, { id: "444444444444444444" });
    await player.queue.add(result.tracks);
    // The fake sends the only TrackStartEvent: a second one would land mid-test and clear a pause.
    const started = new Promise((resolve) => manager.once("trackStart", resolve));
    await player.play();
    await started;
  }

  const lifecycle = new PlayerLifecycle(() => Promise.resolve());
  const db = openDatabase(":memory:");
  return {
    fake,
    player,
    ctx: { t: translator("en"), lavalink: { manager, isAvailable: () => true }, state: new PlayerState(false), lifecycle, settings: openGuildSettings(db), config: { voteSkip: false } },
    async close() {
      lifecycle.clearAll();
      for (const node of [...manager.nodeManager.nodes.values()]) node.destroy();
      await fake.stop();
      db.close();
    },
  };
}
