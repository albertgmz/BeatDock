import { afterEach, describe, expect, jest, spyOn, test } from "bun:test";
import { type FetchList, PublicNodeProvider } from "./publicNodes.ts";

const SECURE_A = { version: "v4", host: "1.1.1.1", port: 443, password: "a", secure: true };
const SECURE_B = { version: "v4", host: "8.8.8.8", port: 443, password: "b", secure: true };
const INSECURE = { version: "v4", host: "9.9.9.9", port: 2333, password: "c", secure: false };

function serve(...bodies: unknown[]): FetchList & { calls: number } {
  const fetchList = Object.assign(
    (): Promise<Response> => {
      const body = bodies[Math.min(fetchList.calls, bodies.length - 1)];
      fetchList.calls++;
      return Promise.resolve(body instanceof Response ? body : Response.json(body));
    },
    { calls: 0 },
  );
  return fetchList;
}

const failing: FetchList = () => Promise.reject(new Error("network down"));

async function drain(provider: PublicNodeProvider, count: number): Promise<(string | undefined)[]> {
  const hosts: (string | undefined)[] = [];
  for (let i = 0; i < count; i++) hosts.push((await provider.next())?.host);
  return hosts;
}

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe("PublicNodeProvider", () => {
  test("keeps only valid, safe v4 nodes and prefers secure ones", async () => {
    const provider = new PublicNodeProvider(
      [],
      serve([
        { ...SECURE_A, host: " 1.1.1.1. " },
        { ...SECURE_A, version: "v3" },
        { ...SECURE_A, host: "10.0.0.1" },
        { ...SECURE_A, host: "localhost" },
        { ...SECURE_A, password: "  " },
        { ...SECURE_A, port: 70000 },
        { ...SECURE_A, password: "x".repeat(513) },
        null,
        "junk",
        SECURE_B,
        INSECURE,
      ]),
    );
    expect(await provider.fetchNodes()).toBe(true);
    expect(await provider.next()).toEqual({ host: "1.1.1.1", port: 443, password: "a", secure: true });
    expect(await provider.next()).toEqual({ host: "8.8.8.8", port: 443, password: "b", secure: true });
  });

  test("falls back to insecure nodes with a warning when none is secure", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => undefined);
    const provider = new PublicNodeProvider([], serve([INSECURE]));
    expect(await provider.fetchNodes()).toBe(true);
    expect((await provider.next())?.host).toBe("9.9.9.9");
    expect(warn.mock.calls.some((args) => args.join(" ").includes("falling back to insecure nodes"))).toBe(true);
  });

  test("honours the host allowlist", async () => {
    const provider = new PublicNodeProvider(["8.8.8.8"], serve([SECURE_A, SECURE_B]));
    await provider.fetchNodes();
    expect(await drain(provider, 2)).toEqual(["8.8.8.8", "8.8.8.8"]);
  });

  test("reports failure when the list cannot be fetched and nothing is cached", async () => {
    spyOn(console, "error").mockImplementation(() => undefined);
    const provider = new PublicNodeProvider([], failing);
    expect(await provider.fetchNodes()).toBe(false);
    expect(await provider.next()).toBeUndefined();
  });

  test("reports failure on a non-array, an error status or no usable node", async () => {
    spyOn(console, "error").mockImplementation(() => undefined);
    spyOn(console, "warn").mockImplementation(() => undefined);
    expect(await new PublicNodeProvider([], serve({ nodes: [] })).fetchNodes()).toBe(false);
    expect(await new PublicNodeProvider([], serve(new Response("oops", { status: 503 }))).fetchNodes()).toBe(false);
    expect(await new PublicNodeProvider([], serve([{ ...SECURE_A, version: "v3" }])).fetchNodes()).toBe(false);
  });

  test("rejects a response over 256 KiB", async () => {
    spyOn(console, "error").mockImplementation(() => undefined);
    const huge = new Response(JSON.stringify([SECURE_A]) + " ".repeat(256 * 1024));
    expect(await new PublicNodeProvider([], serve(huge)).fetchNodes()).toBe(false);
  });

  test("keeps the cached list when a refresh fails", async () => {
    spyOn(console, "warn").mockImplementation(() => undefined);
    const provider = new PublicNodeProvider([], serve([SECURE_A], new Response("down", { status: 500 })));
    await provider.fetchNodes();
    expect(await provider.fetchNodes()).toBe(true);
    expect((await provider.next())?.host).toBe("1.1.1.1");
  });
});

describe("PublicNodeProvider", () => {
  test("refreshes the list once every node was handed out", async () => {
    const fetchList = serve([SECURE_A, SECURE_B], [SECURE_B]);
    const provider = new PublicNodeProvider([], fetchList);
    await provider.fetchNodes();
    expect(await drain(provider, 3)).toEqual(["1.1.1.1", "8.8.8.8", "8.8.8.8"]);
    expect(fetchList.calls).toBe(2);
  });

  test("gives up on a request after 10 seconds", async () => {
    jest.useFakeTimers();
    spyOn(console, "error").mockImplementation(() => undefined);
    const hanging: FetchList = (_url, init) =>
      new Promise((_resolve, reject) => init.signal.addEventListener("abort", () => reject(new Error("aborted"))));
    const result = new PublicNodeProvider([], hanging).fetchNodes();
    jest.advanceTimersByTime(10_000);
    expect(await result).toBe(false);
  });

  test("refreshes every 10 minutes until destroyed", () => {
    jest.useFakeTimers();
    const fetchList = serve([SECURE_A]);
    const provider = new PublicNodeProvider([], fetchList);
    provider.startAutoRefresh();
    jest.advanceTimersByTime(10 * 60_000);
    expect(fetchList.calls).toBe(1);
    provider.destroy();
    jest.advanceTimersByTime(30 * 60_000);
    expect(fetchList.calls).toBe(1);
  });
});
