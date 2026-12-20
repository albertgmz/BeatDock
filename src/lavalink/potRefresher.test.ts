import { afterEach, describe, expect, jest, spyOn, test } from "bun:test";
import { LavalinkManager, type LavalinkNode } from "lavalink-client";
import type { LavalinkConfig } from "../config.ts";
import { type FakeLavalink, startFakeLavalink } from "../testing/fakeLavalink.ts";
import { type PotRefresher, type PotStatus, startPotRefresher } from "./potRefresher.ts";

interface BgutilRequest {
  method: string;
  path: string;
  headers: Headers;
  body: string;
  at: number;
}

interface FakeBgutil {
  url: string;
  requests: BgutilRequest[];
  // Answers the nth request (1-based).
  respond: (n: number) => Response;
  stop(): void;
}

const inOneHour = (): string => new Date(Date.now() + 3_600_000).toISOString();
const potFor = (n: number, expiresAt = inOneHour()): Record<string, string> => ({
  poToken: `pot-token-${n}`,
  contentBinding: `visitor-${n}`,
  expiresAt,
});

function startFakeBgutil(): FakeBgutil {
  const fake: FakeBgutil = {
    url: "",
    requests: [],
    respond: (n) => Response.json(potFor(n)),
    stop: () => undefined,
  };
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (req) => {
      const { method, headers } = req;
      fake.requests.push({ method, path: new URL(req.url).pathname, headers, body: await req.text(), at: Date.now() });
      return fake.respond(fake.requests.length);
    },
  });
  fake.url = `http://127.0.0.1:${server.port}`;
  fake.stop = () => void server.stop(true);
  return fake;
}

let fake: FakeLavalink | undefined;
let bgutil: FakeBgutil | undefined;
let manager: LavalinkManager | undefined;
let refresher: PotRefresher | undefined;

async function waitUntil(condition: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`condition not met within ${timeoutMs} ms`);
    await Bun.sleep(5);
  }
}

function isConnecting(node: LavalinkNode): boolean {
  try {
    return node.connectionStatus === "CONNECTING";
  } catch {
    return false;
  }
}

afterEach(async () => {
  refresher?.stop();
  refresher = undefined;
  const nodes = manager?.nodeManager.nodes;
  if (nodes) {
    // Never destroy a CONNECTING node: its socket close throws an unhandled ws error.
    await waitUntil(() => {
      for (const node of [...nodes.values()]) if (!isConnecting(node)) node.destroy();
      return nodes.size === 0;
    });
  }
  manager = undefined;
  await fake?.stop();
  fake = undefined;
  bgutil?.stop();
  bgutil = undefined;
  jest.restoreAllMocks();
});

interface StartOptions {
  intervalMs?: number;
  firstRetryMs?: number;
  lavalink?: (server: FakeLavalink) => LavalinkConfig;
}

function nodeConnected(target: LavalinkManager): Promise<LavalinkNode> {
  return new Promise((resolve) => target.nodeManager.once("connect", resolve));
}

async function start(options: StartOptions = {}): Promise<{ lavalink: FakeLavalink; pot: FakeBgutil }> {
  const lavalink = await startFakeLavalink();
  const pot = bgutil ?? startFakeBgutil();
  fake = lavalink;
  bgutil = pot;
  const target = new LavalinkManager({
    nodes: [{ id: "n", host: "127.0.0.1", port: lavalink.port, authorization: lavalink.password, retryDelay: 50 }],
    sendToShard: () => undefined,
  });
  manager = target;
  const local: LavalinkConfig = { mode: "local", host: "127.0.0.1", port: lavalink.port, password: lavalink.password };
  refresher = startPotRefresher(
    target,
    {
      lavalink: options.lavalink?.(lavalink) ?? local,
      potRefresh: { bgutilUrl: pot.url, intervalMs: options.intervalMs ?? 60_000 },
    },
    { firstRetryMs: options.firstRetryMs },
  );
  const connected = nodeConnected(target);
  await target.init({ id: "123456789012345678", username: "BeatDockTest" });
  await connected;
  return { lavalink, pot };
}

function pushes(server: FakeLavalink): unknown[] {
  return server.requests.filter((r) => r.method === "POST" && r.path === "/youtube").map((r) => r.body);
}

async function restartLavalink(server: FakeLavalink): Promise<void> {
  if (!manager) throw new Error("not started");
  const reconnected = nodeConnected(manager);
  await server.restart();
  await reconnected;
}

function currentStatus(): PotStatus {
  const status = refresher?.status();
  if (!status) throw new Error("the refresher is off");
  return status;
}

const failing = (): Response => new Response("internal error", { status: 500 });


describe("startPotRefresher", () => {
  test("mints from bgutil and pushes to Lavalink as soon as the node connects", async () => {
    const { lavalink, pot } = await start();
    await waitUntil(() => pushes(lavalink).length === 1);

    expect(pot.requests).toHaveLength(1);
    const [mint] = pot.requests;
    expect(mint).toMatchObject({ method: "POST", path: "/get_pot", body: "{}" });
    expect(mint?.headers.get("content-type")).toBe("application/json");
    expect(mint?.headers.get("origin")).toBeNull();

    const push = lavalink.requests.find((r) => r.path === "/youtube");
    expect(push?.method).toBe("POST");
    expect(push?.headers.get("authorization")).toBe(lavalink.password);
    expect(push?.headers.get("content-type")).toBe("application/json");
    expect(push?.body).toEqual({ poToken: "pot-token-1", visitorData: "visitor-1" });
  });

  test("re-mints and pushes every interval", async () => {
    const { lavalink } = await start({ intervalMs: 60 });
    await waitUntil(() => pushes(lavalink).length >= 3);
    expect(pushes(lavalink).slice(0, 3)).toEqual([1, 2, 3].map((n) => ({ poToken: `pot-token-${n}`, visitorData: `visitor-${n}` })));
  });

  test("does nothing with a public Lavalink node", async () => {
    const { lavalink, pot } = await start({ intervalMs: 60, lavalink: () => ({ mode: "public" }) });
    await Bun.sleep(150);
    expect(pot.requests).toHaveLength(0);
    expect(pushes(lavalink)).toHaveLength(0);
  });

  test("a failing bgutil is retried with a doubling backoff capped at the interval, then recovers", async () => {
    spyOn(console, "warn").mockImplementation(() => undefined);
    bgutil = startFakeBgutil();
    const pot = bgutil;
    pot.respond = (n) => (n === 1 ? Response.json(potFor(1)) : failing());
    const { lavalink } = await start({ intervalMs: 200, firstRetryMs: 50 });

    await waitUntil(() => pot.requests.length >= 6);
    const failedAt = pot.requests.slice(1, 6).map((r) => r.at);
    const gaps = failedAt.slice(1).map((at, i) => at - (failedAt[i] ?? at));
    const [first = 0, second = 0, third = 0, fourth = 0] = gaps;
    expect(first).toBeGreaterThanOrEqual(45);
    expect(second).toBeGreaterThanOrEqual(95);
    expect(third).toBeGreaterThanOrEqual(195);
    // Uncapped it would double to 400 ms.
    expect(fourth).toBeGreaterThanOrEqual(195);
    expect(fourth).toBeLessThan(350);

    pot.respond = (n) => Response.json(potFor(n));
    await waitUntil(() => pushes(lavalink).length === 2, 1000);
    // The push carries the token of the mint that succeeded, the latest bgutil request.
    const n = pot.requests.length;
    expect(pushes(lavalink)[1]).toEqual({ poToken: `pot-token-${n}`, visitorData: `visitor-${n}` });
  });

  test("a failing push is retried and logged as a warning", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => undefined);
    const { lavalink, pot } = await start({
      firstRetryMs: 30,
      lavalink: (server) => ({ mode: "local", host: "127.0.0.1", port: server.port, password: "wrong-password" }),
    });
    await waitUntil(() => pot.requests.length >= 3);
    expect(pushes(lavalink)).toHaveLength(0);
    expect(warn.mock.calls.some((args) => args.join(" ").includes("401"))).toBe(true);
  });
});

describe("startPotRefresher", () => {
  test("after a Lavalink restart the last good token is pushed again right away", async () => {
    spyOn(console, "warn").mockImplementation(() => undefined);
    const { lavalink, pot } = await start();
    await waitUntil(() => pushes(lavalink).length === 1);
    pot.respond = failing;

    await restartLavalink(lavalink);
    await waitUntil(() => pushes(lavalink).length === 2);

    expect(pot.requests).toHaveLength(1);
    expect(pushes(lavalink)[1]).toEqual({ poToken: "pot-token-1", visitorData: "visitor-1" });
  });

  test("after a Lavalink restart an expired token is replaced by a fresh mint", async () => {
    bgutil = startFakeBgutil();
    bgutil.respond = (n) => Response.json(potFor(n, new Date(Date.now() - 1000).toISOString()));
    const { lavalink, pot } = await start();
    await waitUntil(() => pushes(lavalink).length === 1);

    await restartLavalink(lavalink);
    await waitUntil(() => pushes(lavalink).length === 2);

    expect(pot.requests).toHaveLength(2);
    expect(pushes(lavalink)[1]).toEqual({ poToken: "pot-token-2", visitorData: "visitor-2" });
  });

  test("rejects a bgutil answer without a token and keeps retrying", async () => {
    spyOn(console, "warn").mockImplementation(() => undefined);
    bgutil = startFakeBgutil();
    bgutil.respond = (n) => Response.json(n === 1 ? { poToken: "", contentBinding: "v", expiresAt: inOneHour() } : potFor(n));
    const { lavalink } = await start({ firstRetryMs: 20 });
    await waitUntil(() => pushes(lavalink).length === 1);
    expect(pushes(lavalink)[0]).toEqual({ poToken: "pot-token-2", visitorData: "visitor-2" });
  });

  test("stop() cancels the schedule", async () => {
    const { lavalink, pot } = await start({ intervalMs: 40 });
    await waitUntil(() => pushes(lavalink).length === 1);
    refresher?.stop();
    await Bun.sleep(150);
    expect(pot.requests).toHaveLength(1);
  });

  test("never logs the token or the Lavalink password", async () => {
    const lines: string[] = [];
    const record = (...args: unknown[]): void => void lines.push(args.map(String).join(" "));
    for (const method of ["log", "warn", "error"] as const) spyOn(console, method).mockImplementation(record);
    bgutil = startFakeBgutil();
    const secret = "pot-token-secret";
    bgutil.respond = (n) => (n === 1 ? Response.json({ ...potFor(1), poToken: secret }) : new Response(secret, { status: 500 }));
    const { pot } = await start({
      firstRetryMs: 20,
      lavalink: (server) => ({ mode: "local", host: "127.0.0.1", port: server.port, password: "lavalink-secret-pass" }),
    });
    await waitUntil(() => pot.requests.length >= 3);

    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      expect(line).not.toContain(secret);
      expect(line).not.toContain("lavalink-secret-pass");
    }
  });
});

describe("startPotRefresher", () => {
  test("status() reports the last success and the last failure", async () => {
    spyOn(console, "warn").mockImplementation(() => undefined);
    bgutil = startFakeBgutil();
    // Already expired, so the reconnect mints again instead of re-pushing it.
    bgutil.respond = (n) => (n === 1 ? Response.json(potFor(1, new Date(Date.now() - 1000).toISOString())) : new Response("nope", { status: 503 }));
    const { lavalink } = await start({ firstRetryMs: 20 });
    await waitUntil(() => pushes(lavalink).length === 1);
    const ok = currentStatus();
    expect(ok.lastError).toBeNull();
    expect(ok.lastSuccessAt).toBeGreaterThan(Date.now() - 5000);

    await restartLavalink(lavalink);
    await waitUntil(() => currentStatus().lastError !== null);
    const failed = currentStatus();
    expect(failed.lastSuccessAt).toBe(ok.lastSuccessAt);
    expect(failed.lastError?.message).toContain("503");
    expect(failed.lastError?.at).toBeGreaterThanOrEqual(ok.lastSuccessAt ?? 0);
  });

  test("status() never holds the Lavalink password", async () => {
    spyOn(console, "warn").mockImplementation(() => undefined);
    const password = "lavalink-secret-pass";
    bgutil = startFakeBgutil();
    bgutil.respond = () => new Response(`bad ${password}`, { status: 500 });
    await start({
      firstRetryMs: 20,
      lavalink: (server) => ({ mode: "local", host: "127.0.0.1", port: server.port, password }),
    });
    await waitUntil(() => currentStatus().lastError !== null);
    expect(JSON.stringify(currentStatus())).not.toContain(password);
  });

  test("status() is undefined with a public Lavalink node", async () => {
    await start({ lavalink: () => ({ mode: "public" }) });
    expect(refresher?.status()).toBeUndefined();
  });
});

