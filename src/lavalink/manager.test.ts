import { afterEach, describe, expect, jest, mock, spyOn, test } from "bun:test";
import type { TCPSocketListener } from "bun";
import type { LavalinkNode } from "lavalink-client";
import { FAKE_PASSWORD, FakeLavalink, fakeTrack, startFakeLavalink } from "../testing/fakeLavalink.ts";
import { type FreezableProxy, startFreezableProxy } from "../testing/freezableProxy.ts";
import { createLavalink, type Lavalink, type LavalinkDeps } from "./manager.ts";
import type { PublicNode } from "./publicNodes.ts";

const USER = { id: "123456789012345678", username: "BeatDockTest" };
const RETRY_MS = 50;
const HEARTBEAT_MS = 100;

let lavalink: Lavalink | undefined;
let fakes: FakeLavalink[] = [];
let frozen: TCPSocketListener | undefined;
let proxy: FreezableProxy | undefined;

afterEach(async () => {
  jest.useRealTimers();
  await lavalink?.stop();
  frozen?.stop(true);
  frozen = undefined;
  proxy?.stop();
  proxy = undefined;
  await Promise.all(fakes.map((fake) => fake.stop()));
  fakes = [];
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

function within<T>(promise: Promise<T>, timeoutMs = 3000): Promise<T> {
  const timeout = new Promise<never>((_resolve, reject) => {
    setTimeout(() => reject(new Error(`not settled within ${timeoutMs} ms`)), timeoutMs);
  });
  return Promise.race([promise, timeout]);
}

async function fake(options: ConstructorParameters<typeof FakeLavalink>[0] = {}): Promise<FakeLavalink> {
  const server = await startFakeLavalink(options);
  fakes.push(server);
  return server;
}

// A port nobody listens on, that a fake can take later.
async function closedPort(): Promise<number> {
  const server = await startFakeLavalink();
  await server.stop();
  return server.port;
}

function freeze(port: number): unknown[] {
  const accepted: unknown[] = [];
  frozen = Bun.listen({
    hostname: "127.0.0.1",
    port,
    socket: { open: (socket) => void accepted.push(socket), data: () => undefined },
  });
  return accepted;
}

async function local(port: number, deps: Partial<LavalinkDeps> = {}): Promise<Lavalink> {
  lavalink = await createLavalink(
    { lavalink: { mode: "local", host: "127.0.0.1", port, password: FAKE_PASSWORD }, publicNodeHostAllowlist: [] },
    { sendToShard: () => undefined, retryDelayMs: RETRY_MS, ...deps },
  );
  return lavalink;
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

function nextConnect(target: Lavalink): Promise<LavalinkNode> {
  return new Promise((resolve) => target.manager.nodeManager.once("connect", resolve));
}

function mainNode(target: Lavalink): LavalinkNode | undefined {
  return target.manager.nodeManager.nodes.get("main-node");
}

function crashSpies(): { uncaught: ReturnType<typeof mock>; rejected: ReturnType<typeof mock>; restore: () => void } {
  const uncaught = mock(() => undefined);
  const rejected = mock(() => undefined);
  process.on("uncaughtException", uncaught);
  process.on("unhandledRejection", rejected);
  const restore = (): void => {
    process.off("uncaughtException", uncaught);
    process.off("unhandledRejection", rejected);
  };
  return { uncaught, rejected, restore };
}

describe("local Lavalink", () => {
  test("reconnects by itself after a Lavalink restart and picks up the new session", async () => {
    const server = await fake({ sessionId: "before" });
    const target = await local(server.port);
    const connected = nextConnect(target);
    await target.start(USER);
    const node = await within(connected);

    const reconnected = nextConnect(target);
    await server.restart("after");

    expect(await within(reconnected)).toBe(node);
    await waitUntil(() => mainNode(target)?.sessionId === "after");
    expect(mainNode(target)).toBe(node);
    expect(server.connections).toBe(2);
  });

  test("survives many failed attempts without destroying the node, then connects", async () => {
    const port = await closedPort();
    const target = await local(port);
    const destroyed = mock(() => undefined);
    let attempts = 0;
    target.manager.nodeManager.on("destroy", destroyed);
    target.manager.nodeManager.on("reconnecting", () => attempts++);
    const node = mainNode(target);
    if (!node) throw new Error("no main node");
    await target.start(USER);

    await waitUntil(() => attempts >= 10);
    expect(destroyed).not.toHaveBeenCalled();
    expect(mainNode(target)).toBe(node);

    const connected = nextConnect(target);
    await fake({ port });
    expect(await within(connected)).toBe(node);
  });

  test("rides out a frozen Lavalink without crashing and connects once it answers again", async () => {
    const spies = crashSpies();
    try {
      const server = await fake({ sessionId: "before" });
      const port = server.port;
      const target = await local(port);
      const connected = nextConnect(target);
      await target.start(USER);
      const node = await within(connected);

      await server.stop();
      const accepted = freeze(port);
      await waitUntil(() => accepted.length > 0);
      await Bun.sleep(RETRY_MS * 4);
      expect(node.connectionStatus).toBe("CONNECTING");
      expect(mainNode(target)).toBe(node);

      // Dropping the half-open handshake is what lets the client retry; it never times out on its own.
      frozen?.stop(true);
      frozen = undefined;
      const reconnected = nextConnect(target);
      await fake({ port, sessionId: "after" });
      expect(await within(reconnected)).toBe(node);
      await Bun.sleep(RETRY_MS);
      expect(spies.uncaught).not.toHaveBeenCalled();
      expect(spies.rejected).not.toHaveBeenCalled();
    } finally {
      spies.restore();
    }
  });
});

describe("local Lavalink", () => {
  test("stop() while Lavalink is frozen mid-handshake leaves voice, resolves within its timeout and crashes nothing", async () => {
    const spies = crashSpies();
    try {
      const left: string[] = [];
      const server = await fake();
      const port = server.port;
      const target = await local(port, {
        sendToShard: (guildId, payload) => {
          if (payload.op === 4 && payload.d.channel_id === null) left.push(guildId);
        },
        stopTimeoutMs: 200,
      });
      const connected = nextConnect(target);
      await target.start(USER);
      await within(connected);
      target.manager.createPlayer({ guildId: "g1", voiceChannelId: "vc-g1" });

      await server.stop();
      const accepted = freeze(port);
      await waitUntil(() => accepted.length > 0);
      expect(mainNode(target)?.connectionStatus).toBe("CONNECTING");

      await within(target.stop(), 1000);
      expect(left).toEqual(["g1"]);
      expect(target.manager.players.size).toBe(0);

      frozen?.stop(true);
      frozen = undefined;
      await Bun.sleep(RETRY_MS * 4);
      expect(spies.uncaught).not.toHaveBeenCalled();
      expect(spies.rejected).not.toHaveBeenCalled();
    } finally {
      spies.restore();
    }
  });
});

describe("local Lavalink", () => {
  test("closes the old socket after a heartbeat timeout, so a paused Lavalink drops the old session once it resumes", async () => {
    const spies = crashSpies();
    try {
      const song = fakeTrack("First Song");
      const server = await fake({ sessionId: "before", tracks: [song] });
      proxy = startFreezableProxy(server.port);
      const paused = proxy;
      const target = await local(paused.port);
      const node = mainNode(target);
      if (!node) throw new Error("no main node");
      node.options.heartBeatInterval = HEARTBEAT_MS;
      const connected = nextConnect(target);
      await target.start(USER);
      await within(connected);
      const player = target.manager.createPlayer({ guildId: "g1", voiceChannelId: "vc-g1" });
      player.voice = { token: "voice-token", endpoint: "voice.discord.test", sessionId: "voice-session" };
      await player.play({ clientTrack: (await player.search({ query: "First", source: "ytsearch" }, { id: "u1" })).tracks[0] });
      await waitUntil(() => server.players.get("g1")?.track?.encoded === song.encoded);
      // The fake answers pings by itself, so only the freeze below can starve the heartbeat.
      await Bun.sleep(HEARTBEAT_MS * 3);
      expect(node.connected).toBe(true);

      const disconnected = new Promise<void>((resolve) => target.manager.nodeManager.once("disconnect", () => resolve()));
      paused.freeze();
      await within(disconnected);
      await waitUntil(() => paused.clientCloses.includes(0));
      const reconnected = nextConnect(target);
      paused.thaw();
      await within(reconnected);

      await waitUntil(() => !server.sessions.has("before"));
      await waitUntil(() => server.players.get("g1")?.track?.encoded === song.encoded);
      expect(server.sessionId).not.toBe("before");
      expect([...server.sessions.keys()]).toEqual([server.sessionId]);
      expect(spies.uncaught).not.toHaveBeenCalled();
      expect(spies.rejected).not.toHaveBeenCalled();
    } finally {
      spies.restore();
    }
  });

  test("isAvailable() follows the connection of the main node", async () => {
    const server = await fake();
    const target = await local(server.port);
    expect(target.isAvailable()).toBe(false);
    const connected = nextConnect(target);
    await target.start(USER);
    await within(connected);
    expect(target.isAvailable()).toBe(true);

    await server.stop();
    await waitUntil(() => !target.isAvailable());
    const reconnected = nextConnect(target);
    server.listen();
    await within(reconnected);
    expect(target.isAvailable()).toBe(true);
  });
});

describe("local Lavalink", () => {
  test("logs one warning per outage and a reconnected line", async () => {
    const server = await fake();
    const target = await local(server.port);
    const connected = nextConnect(target);
    await target.start(USER);
    await within(connected);
    const warn = spyOn(console, "warn").mockImplementation(() => undefined);
    const info = spyOn(console, "log").mockImplementation(() => undefined);

    await server.stop();
    await Bun.sleep(RETRY_MS * 4);
    const reconnected = nextConnect(target);
    server.listen();
    await within(reconnected);

    const warnings = warn.mock.calls.map((args) => args.join(" "));
    expect(warnings.filter((line) => line.includes("Lavalink node disconnected ("))).toHaveLength(1);
    expect(info.mock.calls.some((args) => args.join(" ").includes("Lavalink reconnected"))).toBe(true);
  });

  test("logs the close code of a disconnect, and the reason when there is one", async () => {
    const server = await fake();
    const target = await local(server.port);
    const connected = nextConnect(target);
    await target.start(USER);
    await within(connected);
    const warn = spyOn(console, "warn").mockImplementation(() => undefined);
    const messages = (): unknown[] =>
      warn.mock.calls.map((args): unknown => args.at(-1)).filter((line) => String(line).startsWith("Lavalink node disconnected"));

    const reconnected = nextConnect(target);
    server.dropSockets(1001);
    await waitUntil(() => messages().length === 1);
    await within(reconnected);
    server.dropSockets(4000, "Shutting down");
    await waitUntil(() => messages().length === 2);

    expect(messages()).toEqual(["Lavalink node disconnected (code 1001)", "Lavalink node disconnected (code 4000, reason: Shutting down)"]);
  });

  test("prints the CRITICAL hint when Lavalink has not connected 5 minutes after start", async () => {
    const port = await closedPort();
    const error = spyOn(console, "error").mockImplementation(() => undefined);
    jest.useFakeTimers();
    const target = await local(port);
    await target.start(USER);

    jest.advanceTimersByTime(5 * 60_000 - 1);
    expect(error).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    const lines = error.mock.calls.map((args) => args.join(" "));
    expect(lines.some((line) => line.includes("CRITICAL: Lavalink has not connected after 5 minutes!"))).toBe(true);
    expect(lines.some((line) => line.includes("docker logs <lavalink-container>"))).toBe(true);
  });
});

describe("public Lavalink", () => {
  function publicNode(server: FakeLavalink): PublicNode {
    return { host: "127.0.0.1", port: server.port, password: server.password, secure: false };
  }

  test("rotates to the next node when the current one dies for good, retrying when none is available", async () => {
    const first = await fake();
    const second = await fake();
    const queue: (PublicNode | undefined)[] = [publicNode(first), undefined, publicNode(second)];
    const provider = { next: (): Promise<PublicNode | undefined> => Promise.resolve(queue.shift()), destroy: () => undefined };
    lavalink = await createLavalink(
      { lavalink: { mode: "public" }, publicNodeHostAllowlist: [] },
      { sendToShard: () => undefined, retryDelayMs: RETRY_MS, publicNodes: provider },
    );
    const target = lavalink;
    const connected = nextConnect(target);
    await target.start(USER);
    await within(connected);
    expect(mainNode(target)?.options.port).toBe(first.port);

    const rotated = nextConnect(target);
    await first.stop();

    const node = await within(rotated);
    expect(node.options.port).toBe(second.port);
    expect(mainNode(target)).toBe(node);
    expect(second.connections).toBe(1);
    expect(target.isAvailable()).toBe(true);
  });

  test("refuses to start when no public node is available", async () => {
    const provider = { next: (): Promise<PublicNode | undefined> => Promise.resolve(undefined), destroy: () => undefined };
    const created = createLavalink(
      { lavalink: { mode: "public" }, publicNodeHostAllowlist: [] },
      { sendToShard: () => undefined, publicNodes: provider },
    );
    await expect(created).rejects.toThrow("Failed to fetch public Lavalink nodes");
  });
});
