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

function rest(server: FakeLavalink, path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`http://127.0.0.1:${server.port}${path}`, {
    ...init,
    headers: { Authorization: server.password, "Content-Type": "application/json" },
  });
}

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
    const raw = waitFor<unknown>((resolve) => manager?.nodeManager.once("raw", (_node, payload) => resolve(payload)));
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

  test("updates the session", async () => {
    fake = await startFakeLavalink({ sessionId: "s1" });
    const response = await rest(fake, "/v4/sessions/s1", {
      method: "PATCH",
      body: JSON.stringify({ resuming: true, timeout: 60 }),
    });
    expect(await response.json()).toEqual({ resuming: true, timeout: 60 });
  });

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

  test("serves /version", async () => {
    fake = await startFakeLavalink();
    expect(await (await rest(fake, "/version")).text()).toMatch(/^4\./);
  });
});
