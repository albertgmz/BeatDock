import { afterEach, describe, expect, test } from "bun:test";
import { type ChatInputCommandInteraction, InteractionContextType, MessageFlags } from "discord.js";
import { LavalinkManager, type LavalinkNode } from "lavalink-client";
import type { Config } from "../config.ts";
import type { BotContext } from "../discord/context.ts";
import { translator } from "../discord/text.ts";
import { EXPECTED_PLUGINS } from "../lavalink/pluginCheck.ts";
import { type FakeLavalink, startFakeLavalink } from "../testing/fakeLavalink.ts";
import { recordingInteraction } from "../testing/lavalinkHarness.ts";
import {
  buildStatusEmbed,
  collectLavalink,
  measureLoopLag,
  type StatusSnapshot,
  scrub,
  statusCommand,
  statusSecrets,
} from "./status.ts";

const t = translator("en");

let fake: FakeLavalink | undefined;
let manager: LavalinkManager | undefined;

afterEach(async () => {
  if (manager) for (const node of [...manager.nodeManager.nodes.values()]) node.destroy();
  await fake?.stop();
  fake = undefined;
  manager = undefined;
});

async function connectedNode(plugins = Object.entries(EXPECTED_PLUGINS).map(([name, version]) => ({ name, version })), password?: string): Promise<LavalinkNode> {
  const server = await startFakeLavalink({ plugins, password });
  fake = server;
  const target = new LavalinkManager({
    nodes: [{ host: "127.0.0.1", port: server.port, authorization: server.password, id: "main-node", retryDelay: 50 }],
    sendToShard: () => undefined,
  });
  manager = target;
  const connected = new Promise<LavalinkNode>((resolve) => target.nodeManager.once("connect", resolve));
  await target.init({ id: "123456789012345678", username: "BeatDockTest" });
  return connected;
}

const local = (port: number): Config["lavalink"] => ({ mode: "local", host: "lavalink", port, password: "youshallnotpass" });

function snapshot(overrides: Partial<StatusSnapshot> = {}): StatusSnapshot {
  return {
    uptimeMs: 3_661_000,
    bunVersion: "1.4.4",
    rssBytes: 120 * 1024 * 1024,
    heapUsedBytes: 40.5 * 1024 * 1024,
    pingMs: 42.4,
    guilds: 3,
    activePlayers: 1,
    loopLagMs: 12.6,
    lavalink: {
      mode: "local",
      address: "lavalink:2333",
      connected: true,
      version: "4.1.1",
      stats: { players: 2, playingPlayers: 1, uptimeMs: 7_200_000, memoryUsedBytes: 100 * 1024 * 1024, memoryAllocatedBytes: 256 * 1024 * 1024, lavalinkLoad: 0.031, systemLoad: 0.25 },
      plugins: [],
    },
    poToken: { lastSuccessAt: 1_700_000_000_000, lastError: null },
    ...overrides,
  };
}

function rendered(embedSnapshot: StatusSnapshot, secrets: string[] = []): string {
  return JSON.stringify(buildStatusEmbed(embedSnapshot, t, secrets, "Groovy Cat").toJSON());
}

describe("measureLoopLag", () => {
  test("reads how late a timer fired, so a blocked event loop shows up", async () => {
    const pending = measureLoopLag(10);
    const until = performance.now() + 60;
    let spins = 0;
    while (performance.now() < until) spins++;
    expect(spins).toBeGreaterThan(0);
    expect(await pending).toBeGreaterThanOrEqual(40);
  });

  test("is never negative", async () => {
    expect(await measureLoopLag(1)).toBeGreaterThanOrEqual(0);
  });
});

describe("statusCommand", () => {
  test("is a guild-only /status offered to every member", () => {
    const data = statusCommand.data.toJSON() as { default_member_permissions?: string };
    expect(data).toMatchObject({ name: "status", contexts: [InteractionContextType.Guild] });
    expect(data.default_member_permissions).toBeUndefined();
  });

  test("answers a non-administrator privately with the diagnostics", async () => {
    const interaction = Object.assign(recordingInteraction(), {
      memberPermissions: { has: () => false },
      client: { user: { username: "Groovy Cat" }, uptime: 1000, ws: { ping: 5 }, guilds: { cache: { size: 1 } } },
    });
    const ctx = {
      t,
      config: { token: "discord-token", lavalink: local(2333), publicNodeHostAllowlist: [] },
      state: { activeCount: 0 },
      lavalink: { manager: { nodeManager: { nodes: new Map() } } },
      potRefresher: { status: () => undefined },
    };

    await statusCommand.execute(interaction as unknown as ChatInputCommandInteraction, ctx as unknown as BotContext);

    expect<unknown>(interaction.responses.map(({ method }) => method)).toEqual(["deferReply", "editReply"]);
    expect(interaction.responses[0]?.options).toEqual({ flags: MessageFlags.Ephemeral });
    expect(JSON.stringify(interaction.responses[1]?.options)).toContain(t("STATUS_TITLE", "Groovy Cat"));
  });
});

describe("collectLavalink", () => {
  test("a local node shows its address, stats and plugin check", async () => {
    const node = await connectedNode([{ name: "youtube-plugin", version: "old" }]);
    fake?.sendEvent({
      op: "stats",
      players: 2,
      playingPlayers: 1,
      uptime: 60_000,
      memory: { free: 1, used: 2048, allocated: 4096, reservable: 8192 },
      cpu: { cores: 4, systemLoad: 0.5, lavalinkLoad: 0.1 },
      frameStats: null,
    });
    await Bun.sleep(50);
    const status = collectLavalink({ lavalink: local(2333), publicNodeHostAllowlist: [] }, node);
    expect(status).toMatchObject({
      mode: "local",
      address: "lavalink:2333",
      connected: true,
      version: "4.1.1",
      stats: { players: 2, playingPlayers: 1, uptimeMs: 60_000, memoryUsedBytes: 2048, memoryAllocatedBytes: 4096, lavalinkLoad: 0.1, systemLoad: 0.5 },
    });
    expect(status.plugins?.map((plugin) => [plugin.name, plugin.actual])).toEqual([
      ["youtube-plugin", "old"],
      ["lavasrc-plugin", null],
      ["soundy", null],
      ["sponsorblock-plugin", null],
    ]);
  });

  test("a public node hides its address unless an allowlist picked it, and skips the plugin check", async () => {
    const node = await connectedNode();
    const open = collectLavalink({ lavalink: { mode: "public" }, publicNodeHostAllowlist: [] }, node);
    expect(open).toMatchObject({ mode: "public", address: null, connected: true, plugins: null });
    const allowlisted = collectLavalink({ lavalink: { mode: "public" }, publicNodeHostAllowlist: ["127.0.0.1"] }, node);
    expect(allowlisted.address).toBe("127.0.0.1");
  });

  test("a node Lavalink has not sent stats for yet reads as pending, not as zeros", async () => {
    const node = await connectedNode();
    expect(collectLavalink({ lavalink: local(2333), publicNodeHostAllowlist: [] }, node).stats).toBe("pending");
  });

  test("no node at all reads as disconnected", () => {
    expect(collectLavalink({ lavalink: { mode: "public" }, publicNodeHostAllowlist: [] }, undefined)).toEqual({
      mode: "public",
      address: null,
      connected: false,
      version: null,
      stats: null,
      plugins: null,
    });
  });
});

describe("buildStatusEmbed", () => {
  // Arguments are markdown-escaped, so "1.4" reads "1\.4" in the raw text and "1.4" in Discord.
  test("shows the bot, Lavalink, plugin and poToken sections", () => {
    const embed = buildStatusEmbed(snapshot(), t, [], "Groovy Cat").toJSON();
    expect(embed.title).toBe("Groovy Cat status");
    expect(embed.fields).toEqual([
      {
        name: "Bot",
        value:
          "Uptime: 1h 1m 1s\nBun: 1\\.4.4\nMemory: 120\\.0 MB RSS, 40\\.5 MB heap\nGateway ping: 42 ms\nServers: 3\nActive players: 1\nEvent loop lag: 13 ms",
      },
      {
        name: "Lavalink",
        value:
          "Mode: own server\nNode: lavalink:2333\nConnected: yes\nVersion: 4\\.1.1\nPlayers: 2 (1 playing)\nUptime: 2h 0s\nMemory: 100\\.0 MB used of 256\\.0 MB\nCPU: 3\\.1% Lavalink, 25\\.0% system",
      },
      { name: "Plugins", value: "All plugins match this release." },
      { name: "YouTube poToken", value: "Last refresh: <t:1700000000:R>" },
    ]);
  });

  test("stats Lavalink has not reported yet are a placeholder, not zeros", () => {
    const lavalink = { ...snapshot().lavalink, stats: "pending" as const };
    const fields = buildStatusEmbed(snapshot({ lavalink }), t, [], "Groovy Cat").toJSON().fields;
    expect(fields?.[1]?.value).toBe("Mode: own server\nNode: lavalink:2333\nConnected: yes\nVersion: 4\\.1.1\nStats: not reported yet");
  });

  test("a public node without an allowlist is never shown by address", () => {
    const lavalink = { ...snapshot().lavalink, mode: "public" as const, address: null, plugins: null };
    const embed = buildStatusEmbed(snapshot({ lavalink, poToken: undefined }), t, [], "Groovy Cat").toJSON();
    expect(embed.fields?.map((field) => field.name)).toEqual(["Bot", "Lavalink"]);
    expect(embed.fields?.[1]?.value).toStartWith("Mode: public\nNode: public node, address hidden\nConnected: yes");
  });

  test("lists plugin drift, a disconnected node, an unknown ping and the last poToken error", () => {
    const lavalink = {
      ...snapshot().lavalink,
      connected: false,
      stats: null,
      plugins: [
        { name: "youtube-plugin", expected: "abc", actual: "old" },
        { name: "soundy", expected: "2.0.0", actual: null },
      ],
    };
    const poToken = { lastSuccessAt: null, lastError: { at: 1_700_000_100_000, message: "mint failed: bgutil answered HTTP 503" } };
    const fields = buildStatusEmbed(snapshot({ pingMs: -1, lavalink, poToken }), t, [], "Groovy Cat").toJSON().fields;
    expect(fields?.[0]?.value).toContain("Gateway ping: n/a");
    expect(fields?.[1]?.value).toBe("Mode: own server\nNode: lavalink:2333\nConnected: no");
    expect(fields?.[2]?.value).toBe("youtube-plugin: old, expected abc\nsoundy: not loaded, expected 2\\.0.0");
    expect(fields?.[3]?.value).toBe("Last refresh: never\nLast error <t:1700000100:R>: mint failed: bgutil answered HTTP 503");
  });

  test("never renders a secret, even one with markdown in it or inside a URL", () => {
    const password = "pass_word*secret";
    const poToken = {
      lastSuccessAt: null,
      lastError: { at: 1_700_000_100_000, message: `push failed: ${password} rejected by http://admin:hunter2@lavalink:2333/youtube` },
    };
    const text = rendered(snapshot({ poToken, lavalink: { ...snapshot().lavalink, version: `4.1.1-${password}` } }), [password]);
    expect(text).not.toContain(password);
    expect(text).not.toContain("pass\\\\_word");
    expect(text).not.toContain("hunter2");
    expect(text).toContain("redacted");
  });
});

describe("scrub", () => {
  test("redacts every secret and the credentials of any URL", () => {
    expect(scrub("token abc in https://user:pw@host/x and wss://k@h", ["abc"])).toBe(
      "token [redacted] in https://[redacted]@host/x and wss://[redacted]@h",
    );
  });
});

describe("statusSecrets", () => {
  test("covers the Discord token, the Lavalink password and the node's authorization", async () => {
    const node = await connectedNode();
    const secrets = statusSecrets({ token: "discord-token", lavalink: local(2333) }, node);
    expect(secrets).toEqual(["discord-token", "youshallnotpass", fake?.password ?? "missing"]);
  });

  test("leaves out a password too short to redact without mangling the embed's numbers and timestamps", async () => {
    const node = await connectedNode([], "1");
    const secrets = statusSecrets({ token: "discord-token", lavalink: local(2333) }, node);
    const fields = (secretList: string[]) => buildStatusEmbed(snapshot(), t, secretList, "Groovy Cat").toJSON().fields;
    expect(fields(secrets)).toEqual(fields([]));
  });

  test("still redacts a password of eight characters or more", async () => {
    const node = await connectedNode([], "8chars!!");
    const secrets = statusSecrets({ token: "discord-token", lavalink: local(2333) }, node);
    const poToken = { lastSuccessAt: null, lastError: { at: 1_700_000_100_000, message: "push failed with 8chars!!" } };
    const text = rendered(snapshot({ poToken }), secrets);
    expect(text).not.toContain("8chars");
    expect(text).toContain("redacted");
  });
});
