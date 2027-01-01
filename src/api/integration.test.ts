// The web panel, the web API and the MCP endpoint together, on one real server.
import { afterEach, describe, expect, test } from "bun:test";
import { type Channel, ChannelType, type ClientUser } from "discord.js";
import pkg from "../../package.json";
import { openDatabase } from "../db.ts";
import { clearEmptyChannelTimer } from "../events/voiceStateUpdate.ts";
import { openHistoryStore } from "../history/store.ts";
import { LOCALES } from "../i18n.ts";
import { GUILD, type PlayerHarness, startPlayerHarness, VOICE } from "../testing/playerHarness.ts";
import type { ApiGuild, ApiVoiceChannel } from "./context.ts";
import { type ApiContext, type ApiServer, startApi } from "./server.ts";

const TOKEN = "t".repeat(32);
const IDLE_GUILD = "999999999999999999";
const GENERAL = "555555555555555552";
const UNKNOWN_GUILD = "123";
const CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' https:; connect-src 'self'; frame-src https://www.youtube-nocookie.com; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const TOOLS = [
  "list_guilds",
  "get_status",
  "get_live",
  "list_servers_channels",
  "get_stats",
  "list_channels",
  "get_player",
  "get_queue",
  "get_history",
  "play",
  "pause",
  "resume",
  "skip",
  "back",
  "stop",
  "shuffle",
  "set_loop",
  "set_volume",
  "clear_queue",
  "set_autoplay",
  "jump_to",
  "seek",
  "start_radio",
];

let harness: PlayerHarness | undefined;
let api: ApiServer | undefined;

afterEach(async () => {
  await api?.stop();
  await harness?.close();
  api = undefined;
  harness = undefined;
  for (const guildId of [GUILD, IDLE_GUILD]) clearEmptyChannelTimer(guildId);
});

function fakeGuild(id: string, name: string, channelId: string): ApiGuild {
  const channel: ApiVoiceChannel = {
    type: ChannelType.GuildVoice,
    id: channelId,
    name: "General",
    rawPosition: 0,
    parent: null,
    viewable: true,
    joinable: true,
    speakable: true,
    full: false,
    members: new Map(),
  };
  return {
    id,
    name,
    memberCount: 2,
    iconURL: () => null,
    channels: { cache: new Map([[channelId, channel]]) },
    members: { fetch: () => Promise.reject(new Error("Unknown Member")) },
  };
}

function fakeContext(started: PlayerHarness): ApiContext {
  const guilds = [fakeGuild(GUILD, "Test guild", VOICE), fakeGuild(IDLE_GUILD, "Idle guild", GENERAL)];
  return {
    ...started.ctx,
    config: {
      token: "discord-token-secret",
      defaultLanguage: "es",
      defaultVolume: 80,
      autoplayTargetCount: 25,
      emptyChannelDestroyMs: 60_000,
      lavalink: { mode: "local", host: "lavalink", port: 2333, password: "youshallnotpass" },
      publicNodeHostAllowlist: [],
    },
    history: openHistoryStore(openDatabase(":memory:")),
    potRefresher: { status: () => undefined },
    playerMessages: {
      has: () => true,
      update: () => Promise.resolve(),
      send: () => Promise.resolve(undefined),
      sendToPlayerChannel: () => Promise.resolve(),
      delete: () => Promise.resolve(),
    },
    client: {
      guilds: { cache: new Map(guilds.map((guild) => [guild.id, guild])) },
      channels: { fetch: (id) => Promise.resolve({ id, isSendable: () => true } as unknown as Channel) },
      user: { id: "123456789012345678", username: "Groovy Cat" } as unknown as ClientUser,
      uptime: 5000,
      ws: { ping: 20 },
    },
  };
}

interface RpcBody {
  jsonrpc: string;
  id: unknown;
  result: {
    protocolVersion: string;
    tools: { name: string }[];
    content: { text: string }[];
    structuredContent: unknown;
    isError: boolean;
  };
  error: { code: number | string; message: string };
}

interface CallOptions {
  method?: string;
  token?: string | null;
  headers?: Record<string, string>;
  body?: string;
}

async function setup() {
  harness = await startPlayerHarness(["One", "Two", "Three"]);
  const ctx = fakeContext(harness);
  const server = startApi(ctx, { token: TOKEN, host: "127.0.0.1", port: 0 });
  if (!server) throw new Error("API did not start");
  api = server;
  const origin = `http://127.0.0.1:${server.port}`;
  const send = (path: string, { method = "GET", token = TOKEN, headers = {}, body }: CallOptions = {}): Promise<Response> =>
    fetch(`${origin}${path}`, { method, body, headers: token === null ? headers : { authorization: `Bearer ${token}`, ...headers } });
  const post = (message: unknown, options: CallOptions = {}): Promise<Response> =>
    send("/mcp", { method: "POST", body: JSON.stringify(message), ...options });
  const rpc = async (method: string, params?: unknown): Promise<RpcBody> => {
    const response = await post({ jsonrpc: "2.0", id: 7, method, params });
    expect(response.status).toBe(200);
    const body = (await response.json()) as RpcBody;
    expect(body).toMatchObject({ jsonrpc: "2.0", id: 7 });
    return body;
  };
  const tool = async (name: string, args?: unknown) => (await rpc("tools/call", { name, arguments: args })).result;
  return { ctx, player: harness.player, origin, send, post, rpc, tool };
}

const PING = { jsonrpc: "2.0", id: 1, method: "ping" };
const errorCode = async (response: Response): Promise<unknown> => ((await response.json()) as RpcBody).error.code;

describe("panel", () => {
  test("its files are public, typed and locked down", async () => {
    const { send } = await setup();
    const files = [
      ["/", "text/html; charset=utf-8"],
      ["/panel.css", "text/css; charset=utf-8"],
      ["/logo.webp", "image/webp"],
      ["/panel.js", "text/javascript; charset=utf-8"],
      ["/live.js", "text/javascript; charset=utf-8"],
      ["/effects.js", "text/javascript; charset=utf-8"],
      ["/shared.js", "text/javascript; charset=utf-8"],
    ] as const;
    for (const [path, type] of files) {
      const response = await send(path, { token: null });
      expect([path, response.status, response.headers.get("content-type")]).toEqual([path, 200, type]);
      expect(response.headers.get("content-security-policy")).toBe(CSP);
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(response.headers.get("referrer-policy")).toBe("no-referrer");
      expect(response.headers.get("cache-control")).toBe("no-cache");
      expect((await response.text()).length).toBeGreaterThan(0);
    }
  });

  test("the page is in the bot's language, embeds every locale and holds no secret", async () => {
    const { send } = await setup();
    const html = await (await send("/", { token: null })).text();
    expect(html).toContain('<html lang="es">');
    const block = /<script id="panel-strings" type="application\/json">([\s\S]*?)<\/script>/.exec(html)?.[1] ?? "{}";
    const strings = JSON.parse(block) as Record<string, Record<string, string>>;
    expect(Object.keys(strings)).toEqual([...LOCALES]);
    for (const locale of LOCALES) expect(strings[locale]?.PANEL_TITLE).toBeTruthy();
    for (const secret of [TOKEN, "discord-token-secret", "youshallnotpass"]) expect(html).not.toContain(secret);
  });
});

describe("the bot's name", () => {
  test("follows a rename without a restart, and is BeatDock before Discord sends the user", async () => {
    const { ctx, send, rpc } = await setup();
    const names = async () => ({
      page: /<title>(.*)<\/title>/.exec(await (await send("/", { token: null })).text())?.[1],
      openApi: ((await (await send("/api/v1/openapi.json")).json()) as { info: { title: string } }).info.title,
      mcp: ((await rpc("initialize", {})).result as unknown as { serverInfo: { name: string } }).serverInfo.name,
    });

    expect(await names()).toEqual({ page: "Groovy Cat", openApi: "Groovy Cat API", mcp: "Groovy Cat" });
    ctx.client.user = { username: "Night Owl" } as unknown as ClientUser;
    expect(await names()).toEqual({ page: "Night Owl", openApi: "Night Owl API", mcp: "Night Owl" });
    ctx.client.user = null;
    expect(await names()).toEqual({ page: "BeatDock", openApi: "BeatDock API", mcp: "BeatDock" });
  });
});

describe("paths and the login lockout", () => {
  test("unknown paths and other methods answer 404 and never lock the address out", async () => {
    const { send } = await setup();
    const cases = [
      ["GET", "/favicon.ico"],
      ["POST", "/"],
      ["DELETE", "/panel.js"],
      ["GET", "/api/v1x"],
      ["GET", "/mcp/other"],
    ] as const;
    for (const [method, path] of [...cases, ...cases]) {
      const response = await send(path, { method, token: null });
      expect([method, path, response.status, await errorCode(response)]).toEqual([method, path, 404, "NOT_FOUND"]);
    }
    expect((await send("/api/v1/guilds")).status).toBe(200);
  });

  test("the API stays private, and a locked out address still gets the panel", async () => {
    const { send } = await setup();
    for (const path of ["/api/v1/guilds", "/api/v1", "/api/v1/", "/api/v1/nope", "/api/v1/openapi.json"]) {
      expect([path, (await send(path, { token: null })).status]).toEqual([path, 401]);
    }
    expect((await send("/api/v1/guilds")).status).toBe(429);
    expect((await send("/", { token: null })).status).toBe(200);
  });
});

describe("MCP access", () => {
  test("needs the token, whatever the method, and its failures count toward the shared lockout", async () => {
    const { send, post } = await setup();
    expect((await post(PING)).status).toBe(200);
    const missing = await post(PING, { token: null });
    expect([missing.status, await errorCode(missing)]).toEqual([401, "UNAUTHORIZED"]);
    for (const method of ["GET", "DELETE"]) expect((await send("/mcp", { method, token: null })).status).toBe(401);
    for (let i = 0; i < 2; i++) expect((await post(PING, { token: "wrong" })).status).toBe(401);
    const locked = await post(PING);
    expect([locked.status, await errorCode(locked)]).toEqual([429, "LOCKED_OUT"]);
    expect((await send("/api/v1/guilds")).status).toBe(429);
  });

  test("only POST is served", async () => {
    const { send } = await setup();
    for (const method of ["GET", "DELETE"]) expect((await send("/mcp", { method })).status).toBe(405);
  });

  test("a foreign origin is refused before acting; the server's own is allowed", async () => {
    const { post, origin, player } = await setup();
    const pause = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "pause", arguments: { guild_id: GUILD } } };
    expect((await post(pause, { headers: { origin: "https://evil.example" } })).status).toBe(403);
    expect(player.paused).toBe(false);
    expect((await post(pause, { headers: { origin } })).status).toBe(200);
    expect(player.paused).toBe(true);
  });

  test("an unsupported protocol version header is refused", async () => {
    const { post } = await setup();
    expect((await post(PING, { headers: { "mcp-protocol-version": "1999-01-01" } })).status).toBe(400);
    expect((await post(PING, { headers: { "mcp-protocol-version": "2025-06-18" } })).status).toBe(200);
  });
});

describe("MCP protocol", () => {
  test("initialize negotiates the version and names the server", async () => {
    const { rpc } = await setup();
    const { result } = await rpc("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "1" } });
    expect(result).toMatchObject({
      protocolVersion: "2025-03-26",
      capabilities: { tools: {} },
      serverInfo: { name: "Groovy Cat", version: pkg.version },
    });
    expect((await rpc("initialize", { protocolVersion: "1999-01-01" })).result.protocolVersion).toBe("2025-11-25");
  });

  test("a notification gets an empty 202", async () => {
    const { post } = await setup();
    const response = await post({ jsonrpc: "2.0", method: "notifications/initialized" });
    expect([response.status, await response.text()]).toEqual([202, ""]);
  });

  test("ping and tools/list", async () => {
    const { rpc } = await setup();
    expect((await rpc("ping")).result as unknown).toEqual({});
    expect((await rpc("tools/list")).result.tools.map(({ name }) => name)).toEqual(TOOLS);
  });

  test("bad messages and arguments are refused, and the server keeps answering", async () => {
    const { send, post, rpc } = await setup();
    const invalid = await send("/mcp", { method: "POST", body: "not json" });
    expect([invalid.status, await errorCode(invalid)]).toEqual([400, -32700]);
    for (const message of [null, [], {}, { jsonrpc: "2.0", id: 1 }]) expect((await post(message)).status).toBe(400);
    const badParams = [
      undefined,
      {},
      { name: "nope" },
      { name: "get_player", arguments: [] },
    ];
    for (const params of badParams) expect((await rpc("tools/call", params)).error.code).toBe(-32602);
    const badArguments = [
      { name: "get_player" },
      { name: "get_player", arguments: { guild_id: 5 } },
      { name: "set_volume", arguments: { guild_id: GUILD, level: 101 } },
    ];
    for (const params of badArguments) expect((await rpc("tools/call", params)).result.isError).toBe(true);
    expect((await send("/api/v1/guilds")).status).toBe(200);
  });
});

describe("MCP tools", () => {
  test("reads return the same data as the API", async () => {
    const { send, tool } = await setup();
    const reads = [
      ["list_guilds", undefined, "/guilds"],
      ["get_live", undefined, "/live"],
      ["list_servers_channels", undefined, "/channels"],
      ["list_channels", { guild_id: IDLE_GUILD }, `/guilds/${IDLE_GUILD}/channels`],
      ["get_queue", { guild_id: GUILD }, `/guilds/${GUILD}/queue`],
      ["get_history", { guild_id: GUILD }, `/guilds/${GUILD}/history`],
    ] as const;
    for (const [name, args, path] of reads) {
      const result = await tool(name, args);
      expect(result.isError).toBe(false);
      expect(result.structuredContent).toEqual(await (await send(`/api/v1${path}`)).json());
    }
    expect((await tool("list_guilds")).structuredContent).toMatchObject({ guilds: [{ id: GUILD }, { id: IDLE_GUILD }] });
    expect((await tool("list_channels", { guild_id: IDLE_GUILD })).structuredContent).toMatchObject({ channels: [{ id: GENERAL }] });
    // Not compared with the API: the period they cover moves with the clock.
    expect((await tool("get_stats")).structuredContent).toMatchObject({ plays: 0, tracks: [] });
    expect((await tool("get_stats", { guild_id: GUILD })).structuredContent).toMatchObject({ plays: 0, requesters: [] });
    expect((await tool("get_player", { guild_id: GUILD })).structuredContent).toMatchObject({ player: { track: { title: "One" } } });
  });

  test("set_volume changes the player", async () => {
    const { tool, player } = await setup();
    expect(await tool("set_volume", { guild_id: GUILD, level: 35 })).toMatchObject({ isError: false, structuredContent: { ok: true, code: "VOLUME_SET" } });
    expect(player.volume).toBe(35);
  });

  test("play with a channel joins it and starts the song", async () => {
    const { ctx, tool } = await setup();
    const result = await tool("play", { guild_id: IDLE_GUILD, query: "Two", channel_id: GENERAL });
    expect(result).toMatchObject({ isError: false, structuredContent: { ok: true, code: "SONG_ADDED", queued: 1 } });
    const joined = ctx.lavalink.manager.getPlayer(IDLE_GUILD);
    expect(joined?.voiceChannelId).toBe(GENERAL);
    expect(joined?.queue.current?.info.title).toBe("Two");
  });

  test("API refusals come back as tool errors with their code", async () => {
    const { tool } = await setup();
    const cases = [
      ["get_player", { guild_id: UNKNOWN_GUILD }, "UNKNOWN_GUILD"],
      ["get_player", { guild_id: "../status" }, "UNKNOWN_GUILD"],
      ["pause", { guild_id: IDLE_GUILD }, "NOTHING_PLAYING"],
      ["play", { guild_id: IDLE_GUILD, query: "Two" }, "NO_PLAYER"],
      // Only the route's own body schema has this limit.
      ["jump_to", { guild_id: GUILD, index: 1_000_001 }, "INVALID_BODY"],
    ] as const;
    for (const [name, args, code] of cases) {
      const result = await tool(name, args);
      expect([name, result.isError, result.content[0]?.text.split(":")[0]]).toEqual([name, true, code]);
    }
  });

  test("an unexpected failure hides its details, and the server keeps answering", async () => {
    const { ctx, send, tool } = await setup();
    ctx.history.list = () => {
      throw new Error("secret path /data/beatdock.db");
    };
    const result = await tool("get_history", { guild_id: GUILD });
    expect<unknown>(result).toEqual({ content: [{ type: "text", text: "INTERNAL: Internal error" }], isError: true });
    expect((await send("/api/v1/guilds")).status).toBe(200);
  });
});
