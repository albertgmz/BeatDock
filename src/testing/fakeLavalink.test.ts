import { afterEach, describe, expect, test } from "bun:test";
import { LavalinkManager, type LavalinkNode } from "lavalink-client";
import { type FakeLavalink, fakeTrack, startFakeLavalink } from "./fakeLavalink.ts";

const TRACKS = [fakeTrack("Never Gonna Give You Up", { author: "Rick Astley" }), fakeTrack("Bohemian Rhapsody")];

let fake: FakeLavalink | undefined;
let manager: LavalinkManager | undefined;

afterEach(async () => {
  if (manager) {
    for (const node of [...manager.nodeManager.nodes.values()]) node.destroy();
  }
  await fake?.stop();
  fake = undefined;
  manager = undefined;
});

function waitFor<T>(register: (resolve: (value: T) => void) => void): Promise<T> {
  return new Promise<T>((resolve) => register(resolve));
}

async function connectManager(server: FakeLavalink): Promise<LavalinkNode> {
  manager = new LavalinkManager({
    nodes: [{ host: "127.0.0.1", port: server.port, authorization: server.password, id: "fake", retryDelay: 50 }],
    sendToShard: () => undefined,
  });
  const connected = waitFor<LavalinkNode>((resolve) => manager?.nodeManager.once("connect", resolve));
  await manager.init({ id: "123456789012345678", username: "BeatDockTest" });
  return connected;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function never(): never {
  throw new Error("missing fixture");
}

async function waitForCondition(condition: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`condition not met within ${timeoutMs} ms`);
    await Bun.sleep(10);
  }
}

function rest(server: FakeLavalink, path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`http://127.0.0.1:${server.port}${path}`, {
    ...init,
    headers: { Authorization: server.password, "Content-Type": "application/json" },
  });
}

// The next raw message from the node that matches.
function nextRaw(matches: (payload: unknown) => boolean = () => true): Promise<unknown> {
  return waitFor<unknown>((resolve) =>
    manager?.nodeManager.on("raw", (_node, payload) => {
      if (matches(payload)) resolve(payload);
    }),
  );
}

const isMarker = (event: unknown): boolean => isObject(event) && event.guildId === "marker";

describe("fake Lavalink with a real lavalink-client", () => {
  test("connects, reports info and answers a search", async () => {
    fake = await startFakeLavalink({ tracks: TRACKS });
    const node = await connectManager(fake);

    expect(fake.connections).toBe(1);
    expect(node.info?.sourceManagers).toEqual(["youtube", "soundcloud"]);
    const result = await node.search({ query: "never gonna", source: "ytmsearch" }, { id: "u1" });
    expect(result.loadType).toBe("search");
    expect(result.tracks.map((track) => track.info.title)).toEqual(["Never Gonna Give You Up"]);
    expect(result.tracks[0]?.info.author).toBe("Rick Astley");
    expect(fake.requests.at(-1)?.query.get("identifier")).toBe("ytmsearch:never gonna");
  });

  test("a search with no match is empty", async () => {
    fake = await startFakeLavalink({ tracks: TRACKS });
    const node = await connectManager(fake);
    const result = await node.search({ query: "nothing like this", source: "ytsearch" }, { id: "u1" });
    expect(result.loadType).toBe("empty");
    expect(result.tracks).toEqual([]);
  });

  test("forwards pushed events to the client", async () => {
    fake = await startFakeLavalink();
    await connectManager(fake);
    const raw = nextRaw();
    fake.sendEvent({ op: "event", type: "TrackEndEvent", guildId: "1", reason: "finished" });
    expect(await raw).toMatchObject({ type: "TrackEndEvent", guildId: "1" });
  });

  test("the client reconnects after dropSockets", async () => {
    fake = await startFakeLavalink();
    const node = await connectManager(fake);
    const reconnected = waitFor<LavalinkNode>((resolve) => manager?.nodeManager.once("connect", resolve));
    fake.dropSockets(4000);
    expect(await reconnected).toBe(node);
    expect(fake.connections).toBe(2);
  });

  test("every new connection gets a new session and drops the previous session's players", async () => {
    fake = await startFakeLavalink({ sessionId: "first", tracks: TRACKS });
    const node = await connectManager(fake);
    await rest(fake, "/v4/sessions/first/players/1", { method: "PATCH", body: "{}" });
    const reconnected = nextRaw((payload) => isObject(payload) && payload.op === "ready");
    fake.dropSockets(4000);
    await reconnected;

    expect(fake.sessionId).not.toBe("first");
    expect(node.sessionId).toBe(fake.sessionId);
    expect(fake.players.size).toBe(0);
    expect((await rest(fake, "/v4/sessions/first/players/1")).status).toBe(404);
  });
});

describe("fake Lavalink with a real lavalink-client", () => {
  test("sends a TrackStartEvent after a PATCH sets a track, unless noReplace keeps the current one", async () => {
    fake = await startFakeLavalink({ sessionId: "s1", tracks: TRACKS });
    await connectManager(fake);
    const events: unknown[] = [];
    manager?.nodeManager.on("raw", (_node, payload) => void events.push(payload));
    const [first, second] = TRACKS;
    const patch = (query: string, encoded: string | undefined): Promise<Response> =>
      rest(fake ?? never(), `/v4/sessions/s1/players/7${query}`, { method: "PATCH", body: JSON.stringify({ track: { encoded } }) });

    await patch("", first?.encoded);
    await patch("?noReplace=true", second?.encoded);
    fake.sendEvent({ op: "event", type: "TrackEndEvent", guildId: "marker", reason: "finished" });
    await waitForCondition(() => events.some(isMarker));

    const starts = events.filter((event) => isObject(event) && event.type === "TrackStartEvent");
    expect(starts).toEqual([{ op: "event", type: "TrackStartEvent", guildId: "7", track: first }]);
    expect(fake.players.get("7")?.track).toEqual(first ?? never());
  });

  test("the client reconnects to the new session after restart", async () => {
    fake = await startFakeLavalink({ sessionId: "before" });
    const node = await connectManager(fake);
    const reconnected = waitFor<LavalinkNode>((resolve) => manager?.nodeManager.once("connect", resolve));
    await fake.restart("after");
    await reconnected;
    expect(node.sessionId).toBe("after");
  });
});

describe("fake Lavalink REST", () => {
  test("rejects a wrong password with 401", async () => {
    fake = await startFakeLavalink({ password: "secret" });
    const response = await fetch(`http://127.0.0.1:${fake.port}/v4/info`, { headers: { Authorization: "wrong" } });
    expect(response.status).toBe(401);
  });

  test("records PATCHed players and lists, fetches and deletes them", async () => {
    fake = await startFakeLavalink({ sessionId: "s1", tracks: TRACKS });
    const track = TRACKS[0];
    const response = await rest(fake, "/v4/sessions/s1/players/42", {
      method: "PATCH",
      body: JSON.stringify({ track: { encoded: track?.encoded }, volume: 80 }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ guildId: "42", volume: 80, paused: false, track });
    expect(fake.players.get("42")).toMatchObject({ volume: 80, track });
    expect(fake.requests.at(-1)).toMatchObject({
      method: "PATCH",
      path: "/v4/sessions/s1/players/42",
      body: { volume: 80 },
    });

    await rest(fake, "/v4/sessions/s1/players/42", { method: "PATCH", body: JSON.stringify({ paused: true }) });
    expect(fake.players.get("42")).toMatchObject({ volume: 80, paused: true, track });
    expect(await (await rest(fake, "/v4/sessions/s1/players")).json()).toHaveLength(1);
    expect((await rest(fake, "/v4/sessions/s1/players/42")).status).toBe(200);

    expect((await rest(fake, "/v4/sessions/s1/players/42", { method: "DELETE" })).status).toBe(204);
    expect(fake.players.has("42")).toBe(false);
    expect((await rest(fake, "/v4/sessions/s1/players/42")).status).toBe(404);
  });

  test("accepts a youtube-source poToken push with 204 and records it with its headers", async () => {
    fake = await startFakeLavalink();
    const body = { poToken: "pot", visitorData: "visitor" };
    const response = await rest(fake, "/youtube", { method: "POST", body: JSON.stringify(body) });
    expect(response.status).toBe(204);
    const recorded = fake.requests.at(-1);
    expect(recorded).toMatchObject({ method: "POST", path: "/youtube", body });
    expect(recorded?.headers.get("content-type")).toBe("application/json");
    const denied = await fetch(`http://127.0.0.1:${fake.port}/youtube`, { method: "POST", headers: { Authorization: "wrong" } });
    expect(denied.status).toBe(401);
  });

  test("updates the session", async () => {
    fake = await startFakeLavalink({ sessionId: "s1" });
    const response = await rest(fake, "/v4/sessions/s1", {
      method: "PATCH",
      body: JSON.stringify({ resuming: true, timeout: 60 }),
    });
    expect(await response.json()).toEqual({ resuming: true, timeout: 60 });
  });
});

describe("fake Lavalink REST", () => {
  test("restart keeps the port, clears players and makes the old session stale", async () => {
    fake = await startFakeLavalink({ sessionId: "old" });
    const port = fake.port;
    await rest(fake, "/v4/sessions/old/players/1", { method: "PATCH", body: "{}" });

    await fake.restart("new");

    expect(fake.port).toBe(port);
    expect(fake.sessionId).toBe("new");
    expect(fake.players.size).toBe(0);
    const stale = await rest(fake, "/v4/sessions/old/players/1", { method: "PATCH", body: "{}" });
    expect(stale.status).toBe(404);
    expect(await stale.json()).toMatchObject({ status: 404, message: "Session not found" });
    expect((await rest(fake, "/v4/sessions/new/players")).status).toBe(200);
  });

  test("keeps each session, with its players, for as long as its websocket stays open", async () => {
    fake = await startFakeLavalink({ sessionId: "first" });
    const server = fake;
    const open = async (): Promise<{ ws: WebSocket; sessionId: unknown }> => {
      const ws = new WebSocket(`ws://127.0.0.1:${server.port}/v4/websocket`, { headers: { Authorization: server.password } });
      const ready = await new Promise<unknown>((resolve) => ws.addEventListener("message", (event) => resolve(JSON.parse(String(event.data)))));
      return { ws, sessionId: isObject(ready) ? ready.sessionId : undefined };
    };
    const first = await open();
    const second = await open();
    await rest(server, "/v4/sessions/first/players/1", { method: "PATCH", body: "{}" });

    expect(first.sessionId).toBe("first");
    expect(second.sessionId).toBe(server.sessionId);
    expect(server.sessions.get("first")?.has("1")).toBe(true);

    first.ws.close();
    await waitForCondition(() => !server.sessions.has("first"));
    expect((await rest(server, "/v4/sessions/first/players/1")).status).toBe(404);
    expect((await rest(server, `/v4/sessions/${server.sessionId}/players`)).status).toBe(200);
    second.ws.close();
  });

  test("serves /version", async () => {
    fake = await startFakeLavalink();
    expect(await (await rest(fake, "/version")).text()).toMatch(/^4\./);
  });
});
