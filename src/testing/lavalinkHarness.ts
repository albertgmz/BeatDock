// Shared test setup for the play and search flows: a real lavalink-client manager on the fake node,
// a context with recorded player-message calls, and an interaction that records every response.
import { type LavalinkNode, LavalinkManager, type Track } from "lavalink-client";
import { translator } from "../discord/text.ts";
import { PlayerLifecycle } from "../player/lifecycle.ts";
import { PlayerState } from "../player/state.ts";
import { type FakeLavalink, type FakeTrack, startFakeLavalink } from "./fakeLavalink.ts";

export const GUILD = "111111111111111111";

export function testTrack(title: string, info: Partial<Track["info"]> = {}): Track {
  return {
    info: {
      identifier: title,
      title,
      author: "Artist",
      duration: 61_000,
      artworkUrl: null,
      uri: "https://www.youtube.com/watch?v=id",
      sourceName: "youtube",
      isSeekable: true,
      isStream: false,
      isrc: null,
      ...info,
    },
    pluginInfo: {},
  };
}

export interface LavalinkHarness {
  fake: FakeLavalink;
  manager: LavalinkManager;
  close(): Promise<void>;
}

export async function startLavalinkHarness(tracks: FakeTrack[]): Promise<LavalinkHarness> {
  const fake = await startFakeLavalink({ tracks });
  const manager = new LavalinkManager({
    nodes: [{ host: "127.0.0.1", port: fake.port, authorization: fake.password, id: "fake", retryDelay: 50 }],
    sendToShard: () => undefined,
    autoSkip: true,
  });
  const connected = new Promise<LavalinkNode>((resolve) => manager.nodeManager.once("connect", resolve));
  await manager.init({ id: "123456789012345678", username: "BeatDockTest" });
  await connected;
  return {
    fake,
    manager,
    close: async () => {
      for (const node of [...manager.nodeManager.nodes.values()]) node.destroy();
      await fake.stop();
    },
  };
}

export function testContext(manager: LavalinkManager, { available = true, hasPlayerMessage = false } = {}) {
  const playerMessageCalls: string[] = [];
  return {
    playerMessageCalls,
    t: translator("en"),
    config: { defaultVolume: 80, autoplayTargetCount: 25 },
    lavalink: { manager, isAvailable: () => available },
    state: new PlayerState(false),
    lifecycle: new PlayerLifecycle(() => Promise.resolve()),
    client: { channels: { fetch: () => Promise.resolve(null) } },
    playerMessages: {
      has: () => hasPlayerMessage,
      update: (guildId: string) => {
        playerMessageCalls.push(`update ${guildId}`);
        return Promise.resolve();
      },
      send: () => {
        playerMessageCalls.push("send");
        return Promise.resolve(undefined);
      },
    },
  };
}

export interface Response {
  method: string;
  options: unknown;
}

// Every response method records its call; deferred/replied follow discord.js.
export function recordingInteraction() {
  const responses: Response[] = [];
  const record =
    (method: string, marks?: "deferred" | "replied") =>
    (options?: unknown): Promise<undefined> => {
      responses.push({ method, options });
      if (marks) interaction[marks] = true;
      return Promise.resolve(undefined);
    };
  const interaction = {
    responses,
    deferred: false,
    replied: false,
    reply: record("reply", "replied"),
    followUp: record("followUp"),
    update: record("update", "replied"),
    deferReply: record("deferReply", "deferred"),
    deferUpdate: record("deferUpdate", "deferred"),
    editReply: record("editReply"),
  };
  return interaction;
}

// The last response's content (or undefined), for short assertions.
export function lastContent(responses: readonly Response[]): unknown {
  const options = responses.at(-1)?.options;
  return typeof options === "object" && options !== null && "content" in options ? options.content : undefined;
}
