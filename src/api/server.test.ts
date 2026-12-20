import { afterEach, describe, expect, test } from "bun:test";
import pkg from "../../package.json";
import { openDatabase } from "../db.ts";
import { openHistoryStore } from "../history/store.ts";
import { fakeTrack } from "../testing/fakeLavalink.ts";
import { GUILD, type PlayerHarness, startPlayerHarness, VOICE, waitUntil } from "../testing/playerHarness.ts";
import { type ApiContext, type ApiServer, startApi } from "./server.ts";

const TOKEN = "t".repeat(32);
const OTHER_GUILD = "999999999999999999";
const PLAYLIST_URL = "http://93.184.216.34/playlist";

let harness: PlayerHarness | undefined;
let api: ApiServer | undefined;

afterEach(async () => {
  await api?.stop();
  await harness?.close();
  api = undefined;
  harness = undefined;
});

// Only the fields these tests read.
interface Operation {
  parameters: unknown;
  requestBody: { content: Record<string, { schema: unknown }> };
}

interface ApiBody {
  error: { code: string };
  code: string;
  tracks: { title: string }[];
  player: { track: object };
  openapi: string;
  components: { securitySchemes: { bearer: unknown } };
  paths: Record<string, Record<string, Operation>>;
}

interface SetupOptions {
  titles?: string[];
  available?: boolean;
  now?: () => number;
}

async function setup({ titles = ["One", "Two", "Three"], available = true, now }: SetupOptions = {}) {
  const started = await startPlayerHarness(titles);
  harness = started;
  const db = openDatabase(":memory:");
  const history = openHistoryStore(db);
  const messageUpdates: string[] = [];
  const guild = { id: GUILD, name: "Test guild" };
  const emptyGuild = { id: OTHER_GUILD, name: "Idle guild" };
  const ctx: ApiContext = {
    ...started.ctx,
    lavalink: { manager: started.ctx.lavalink.manager, isAvailable: () => available },
    config: { token: "discord-token-secret", defaultLanguage: "en", lavalink: { mode: "local", host: "lavalink", port: 2333, password: "youshallnotpass" }, publicNodeHostAllowlist: [] },
    history,
    potRefresher: { status: () => undefined },
    playerMessages: {
      has: () => true,
      update: (guildId: string) => {
        messageUpdates.push(guildId);
        return Promise.resolve();
      },
    },
    client: {
      guilds: { cache: new Map([[GUILD, guild], [OTHER_GUILD, emptyGuild]]) },
      user: { id: "123456789012345678" },
      uptime: 5000,
      ws: { ping: 20 },
    },
  };
  const server = startApi(ctx, { token: TOKEN, host: "127.0.0.1", port: 0 }, now);
  if (!server) throw new Error("API did not start");
  api = server;
  const call = async (path: string, init: { method?: string; body?: unknown; token?: string | null } = {}) => {
    const { method = "GET", body, token = TOKEN } = init;
    const response = await fetch(`http://127.0.0.1:${server.port}${path}`, {
      method,
      headers: token === null ? {} : { authorization: `Bearer ${token}` },
      body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    });
    return { status: response.status, headers: response.headers, body: (await response.json().catch(() => ({}))) as ApiBody };
  };
  const act = (action: string, body?: unknown) => call(`/api/v1/guilds/${GUILD}/${action}`, { method: "POST", body });
  return { ...started, ctx, call, act, history, messageUpdates, server };
}

describe("authentication", () => {
  test("a wrong, missing or query-string token is refused", async () => {
    const { call } = await setup();
    expect((await call("/api/v1/guilds", { token: "x".repeat(32) })).status).toBe(401);
    expect((await call("/api/v1/guilds", { token: null })).status).toBe(401);
    expect((await call(`/api/v1/guilds?token=${TOKEN}`, { token: null })).status).toBe(401);
    expect((await call("/api/v1/openapi.json", { token: null })).status).toBe(401);
  });

  test("repeated failures lock the address out, even with the right token, until the lockout ends", async () => {
    let time = 1_000_000;
    const { call } = await setup({ now: () => time });
    for (let i = 0; i < 5; i++) expect((await call("/api/v1/guilds", { token: "bad" })).status).toBe(401);
    const locked = await call("/api/v1/guilds");
    expect(locked.status).toBe(429);
    expect(locked.headers.get("retry-after")).toBe("300");
    time += 300_000;
    expect((await call("/api/v1/guilds")).status).toBe(200);
  });

  test("old failures do not add up to a lockout", async () => {
    let time = 1_000_000;
    const { call } = await setup({ now: () => time });
    for (let i = 0; i < 4; i++) await call("/api/v1/guilds", { token: "bad" });
    time += 61_000;
    await call("/api/v1/guilds", { token: "bad" });
    expect((await call("/api/v1/guilds")).status).toBe(200);
  });
});

describe("startApi", () => {
  test("refuses a token shorter than 32 characters", async () => {
    const { ctx } = await setup();
    expect(startApi(ctx, { token: "short", host: "127.0.0.1", port: 0 })).toBeNull();
  });

  test("a port in use is reported, not thrown", async () => {
    const { ctx, server } = await setup();
    expect(startApi(ctx, { token: TOKEN, host: "127.0.0.1", port: server.port })).toBeNull();
  });
});

describe("reads", () => {
  test("lists guilds", async () => {
    const { call } = await setup();
    expect<unknown>((await call("/api/v1/guilds")).body).toEqual({
      guilds: [
        { id: GUILD, name: "Test guild", playing: true },
        { id: OTHER_GUILD, name: "Idle guild", playing: false },
      ],
    });
  });

  test("shows the player and the queue", async () => {
    const { call } = await setup();
    const { player } = (await call(`/api/v1/guilds/${GUILD}/player`)).body;
    expect(player).toMatchObject({ voiceChannelId: VOICE, playing: true, paused: false, loop: "off", autoplay: false, queueLength: 2 });
    expect(player.track).toMatchObject({ title: "One", author: "Fake Artist", durationMs: 180000 });
    const queue = (await call(`/api/v1/guilds/${GUILD}/queue`)).body;
    expect(queue.tracks.map((track) => track.title)).toEqual(["Two", "Three"]);
  });

  test("a guild without a player has a null player and an empty queue", async () => {
    const { call } = await setup();
    expect<unknown>((await call(`/api/v1/guilds/${OTHER_GUILD}/player`)).body).toEqual({ player: null });
    expect<unknown>((await call(`/api/v1/guilds/${OTHER_GUILD}/queue`)).body).toEqual({ tracks: [] });
  });

  test("lists the guild's history", async () => {
    const { call, history } = await setup();
    history.record({ guildId: GUILD, title: "Old", author: "A", uri: null, source: "youtube", durationMs: 1, requesterId: null, autoplay: false, playedAt: 5 });
    const { tracks } = (await call(`/api/v1/guilds/${GUILD}/history`)).body;
    expect(tracks).toMatchObject([{ title: "Old", playedAt: 5 }]);
  });

  test("status reports bot and Lavalink without secrets", async () => {
    const { call } = await setup();
    const { body } = await call("/api/v1/status");
    expect(body).toMatchObject({ guilds: 2, pingMs: 20, lavalink: { mode: "local", connected: true } });
    expect(JSON.stringify(body)).not.toContain("youshallnotpass");
    expect(JSON.stringify(body)).not.toContain("discord-token-secret");
  });

  test("unknown guilds, unknown paths and wrong methods", async () => {
    const { call } = await setup();
    const unknown = await call("/api/v1/guilds/123/player");
    expect(unknown.status).toBe(404);
    expect(unknown.body.error.code).toBe("UNKNOWN_GUILD");
    expect((await call("/api/v1/nope")).status).toBe(404);
    expect((await call("/api/v1/guilds", { method: "POST" })).status).toBe(405);
    expect((await call(`/api/v1/guilds/${GUILD}/skip`)).status).toBe(405);
  });
});

describe("actions", () => {
  test("pause and resume, refusing a repeat", async () => {
    const { act, player } = await setup();
    expect<unknown>((await act("pause")).body).toEqual({ ok: true, code: "PAUSED", message: "⏸️ Paused" });
    expect(player.paused).toBe(true);
    const again = await act("pause");
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe("ALREADY_PAUSED");
    expect((await act("resume")).body.code).toBe("RESUMED");
    expect(player.paused).toBe(false);
  });

  test("skip and back", async () => {
    const { act, player, fake } = await setup();
    expect((await act("skip")).status).toBe(200);
    await waitUntil(() => player.queue.current?.info.title === "Two");
    fake.sendEvent({ op: "event", type: "TrackStartEvent", guildId: GUILD, track: fake.players.get(GUILD)?.track });
    await waitUntil(() => player.queue.previous.length > 0);
    expect((await act("back")).body.code).toBe("PLAYING_PREVIOUS");
    await waitUntil(() => player.queue.current?.info.title === "One");
  });

  test("shuffle, loop and volume", async () => {
    const { act, player } = await setup();
    expect((await act("shuffle")).body.code).toBe("QUEUE_SHUFFLED");
    expect((await act("loop", { mode: "queue" })).body.code).toBe("LOOP_QUEUE_ENABLED");
    expect(player.repeatMode).toBe("queue");
    expect((await act("volume", { level: 0 })).body.code).toBe("VOLUME_SET");
    expect(player.volume).toBe(0);
  });

  test("stop ends the player", async () => {
    const { act, ctx } = await setup();
    expect((await act("stop")).body.code).toBe("STOPPED_PLAYBACK");
    expect(ctx.lavalink.manager.getPlayer(GUILD)).toBeUndefined();
  });

  test("stop keeps a 24/7 guild's bot in voice", async () => {
    const { act, ctx } = await setup();
    ctx.settings.get = () => ({ alwaysOn: true, voiceChannelId: VOICE, textChannelId: null });
    await act("stop");
    expect(ctx.lavalink.manager.getPlayer(GUILD)).toBeDefined();
  });

  test("without a player every action is refused", async () => {
    const { call } = await setup();
    for (const action of ["pause", "resume", "skip", "back", "stop", "shuffle"]) {
      const response = await call(`/api/v1/guilds/${OTHER_GUILD}/${action}`, { method: "POST" });
      expect(response.body.error.code).toBe("NOTHING_PLAYING");
      expect(response.status).toBe(409);
    }
  });

  test("says when Lavalink is down instead of acting", async () => {
    const { act, player } = await setup({ available: false });
    for (const action of ["pause", "stop", "shuffle"]) {
      const response = await act(action);
      expect([response.status, response.body.error.code]).toEqual([503, "LAVALINK_UNAVAILABLE"]);
    }
    expect(player.paused).toBe(false);
  });
});

describe("actions", () => {
  test("invalid bodies are rejected", async () => {
    const { act } = await setup();
    const cases: [string, unknown][] = [
      ["volume", undefined],
      ["volume", { level: 101 }],
      ["volume", { level: -1 }],
      ["volume", { level: 1.5 }],
      ["volume", { level: "50" }],
      ["volume", { level: 50, extra: 1 }],
      ["loop", { mode: "all" }],
      ["play", {}],
      ["play", { query: "" }],
      ["play", { query: "a".repeat(501) }],
      ["play", { query: "a", next: "yes" }],
      ["play", "not json"],
      ["play", "[]"],
    ];
    for (const [action, body] of cases) {
      const response = await act(action, body);
      expect([action, body, response.status]).toEqual([action, body, 400]);
      expect(response.body.error.code).toBe("INVALID_BODY");
    }
    expect((await act("play", { query: "a".repeat(20_000) })).status).toBe(413);
  });
});

describe("play", () => {
  test("queues a search result, next in line when asked, and refreshes the player message", async () => {
    const { act, player, messageUpdates } = await setup();
    const response = await act("play", { query: "Fake Artist", next: true });
    expect(response.body).toMatchObject({ ok: true, code: "SONG_ADDED_NEXT", queued: 1 });
    expect(player.queue.tracks).toHaveLength(3);
    expect(player.queue.tracks[0]?.info.title).toBe("One");
    expect(messageUpdates).toContain(GUILD);
  });

  test("caps a playlist at 100 tracks", async () => {
    const { act, player, fake } = await setup();
    fake.addPlaylist(PLAYLIST_URL, "Big", Array.from({ length: 150 }, (_, i) => fakeTrack(`P${i}`)));
    const response = await act("play", { query: PLAYLIST_URL });
    expect(response.body).toMatchObject({ code: "PLAYLIST_ADDED", queued: 100 });
    expect(player.queue.tracks).toHaveLength(102);
  });

  test("refuses an SSRF query", async () => {
    const { act } = await setup();
    const response = await act("play", { query: "http://127.0.0.1:2333/x" });
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe("QUERY_NOT_ALLOWED");
  });

  test("needs a player, Lavalink and a result", async () => {
    const { act, call } = await setup();
    const idle = await call(`/api/v1/guilds/${OTHER_GUILD}/play`, { method: "POST", body: { query: "x" } });
    expect([idle.status, idle.body.error.code]).toEqual([409, "NO_PLAYER"]);
    const nothing = await act("play", { query: "zzz" });
    expect([nothing.status, nothing.body.error.code]).toEqual([409, "NO_RESULTS"]);
  });

  test("says when Lavalink is down", async () => {
    const { act } = await setup({ available: false });
    const response = await act("play", { query: "Fake Artist" });
    expect([response.status, response.body.error.code]).toEqual([503, "LAVALINK_UNAVAILABLE"]);
  });
});

const operationNames = ([path, methods]: [string, object]): string[] =>
  Object.keys(methods).map((method) => `${method.toUpperCase()} ${path.replace("/api/v1", "")}`);

describe("OpenAPI document", () => {
  test("describes every endpoint with the schemas that validate it", async () => {
    const { call } = await setup();
    const { body } = await call("/api/v1/openapi.json");
    expect(body.openapi).toBe("3.1.0");
    expect<unknown>(body).toMatchObject({ servers: [{ url: "/" }] });
    expect(body.components.securitySchemes.bearer).toEqual({ type: "http", scheme: "bearer" });
    const operations = Object.entries(body.paths).flatMap(operationNames);
    expect(operations.sort()).toEqual(
      [
        "GET /guilds",
        "GET /guilds/{id}/history",
        "GET /guilds/{id}/player",
        "GET /guilds/{id}/queue",
        "GET /openapi.json",
        "GET /status",
        ...["back", "loop", "pause", "play", "resume", "shuffle", "skip", "stop", "volume"].map((action) => `POST /guilds/{id}/${action}`),
      ].sort(),
    );
    const volume = body.paths["/api/v1/guilds/{id}/volume"]?.post;
    expect(volume?.requestBody.content["application/json"]?.schema).toEqual({
      type: "object",
      properties: { level: { type: "integer", minimum: 0, maximum: 100 } },
      required: ["level"],
      additionalProperties: false,
    });
    expect(volume?.parameters).toEqual([{ name: "id", in: "path", required: true, schema: { type: "string" } }]);
  });

  test("reports the package version", async () => {
    const { call } = await setup();
    const { body } = await call("/api/v1/openapi.json");
    expect<unknown>(body).toMatchObject({ info: { version: pkg.version } });
  });
});
