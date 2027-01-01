import { describe, expect, test } from "bun:test";
import pkg from "../../package.json";
import { handleMcp, mcpTools, type McpApi } from "./handler.ts";

const MCP_URL = "https://bot.example/mcp";
const GUILD_ID = "123456789012345678";

const VERSIONS = ["2026-07-28", "2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

type Method = "GET" | "POST";

interface ApiCall {
  method: Method;
  path: string;
  body: Record<string, unknown> | undefined;
}

interface Stub {
  api: McpApi;
  calls: ApiCall[];
}

function stubApi(respond: (call: ApiCall) => unknown = () => ({ ok: true })): Stub {
  const calls: ApiCall[] = [];
  const api: McpApi = {
    botName: "Groovy Cat",
    call: (method, path, body) => {
      const call = { method, path, body };
      calls.push(call);
      return Promise.resolve(respond(call));
    },
  };
  return { api, calls };
}

interface JsonRpcReply {
  jsonrpc?: unknown;
  id?: unknown;
  result?: unknown;
  error?: { code?: unknown; message?: unknown; data?: unknown };
}

function postRequest(body: unknown, headers: Record<string, string> = {}): Request {
  return new Request(MCP_URL, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

async function callRpc(api: McpApi, payload: unknown, headers: Record<string, string> = {}) {
  const response = await handleMcp(postRequest(payload, headers), api);
  const text = await response.text();
  const json = text === "" ? undefined : (JSON.parse(text) as JsonRpcReply);
  return { status: response.status, headers: response.headers, text, json };
}

function rpcRequest(id: string | number, method: string, params?: Record<string, unknown>) {
  return { jsonrpc: "2.0", id, method, params };
}

function toolCall(name: string, args: unknown = {}) {
  return rpcRequest(1, "tools/call", { name, arguments: args });
}

describe("MCP transport", () => {
  test("GET and DELETE return 405 without calling the API", async () => {
    const { api, calls } = stubApi();
    for (const method of ["GET", "DELETE"]) {
      const response = await handleMcp(new Request(MCP_URL, { method }), api);
      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("POST");
      await response.text();
    }
    expect(calls).toEqual([]);
  });

  test("allows an absent or same-origin Origin header", async () => {
    const { api } = stubApi();
    const ping = rpcRequest(1, "ping");
    expect((await callRpc(api, ping)).status).toBe(200);
    expect((await callRpc(api, ping, { origin: "https://bot.example" })).status).toBe(200);
  });

  test("rejects a cross-origin Origin header before acting", async () => {
    const { api, calls } = stubApi();
    const wrongScheme = await callRpc(api, toolCall("list_guilds"), { origin: "http://bot.example" });
    expect(wrongScheme.status).toBe(403);
    const evil = await callRpc(api, toolCall("list_guilds"), { origin: "https://evil.example" });
    expect(evil.status).toBe(403);
    const badJson = await callRpc(api, "{not json", { origin: "https://evil.example" });
    expect(badJson.status).toBe(403);
    expect(calls).toEqual([]);
  });

  test("accepts supported protocol version headers and rejects unsupported ones", async () => {
    const { api } = stubApi();
    const ping = rpcRequest(1, "ping");
    for (const version of ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"]) {
      expect((await callRpc(api, ping, { "mcp-protocol-version": version })).status).toBe(200);
    }
    const bad = await callRpc(api, ping, { "mcp-protocol-version": "2099-01-01" });
    expect(bad.status).toBe(400);
    expect(bad.json?.error).toEqual({
      code: -32022,
      message: "Unsupported protocol version",
      data: { supported: VERSIONS, requested: "2099-01-01" },
    });
  });

});

describe("MCP JSON-RPC parsing", () => {
  test("invalid JSON returns a -32700 parse error with 400", async () => {
    const { api, calls } = stubApi();
    const reply = await callRpc(api, "{not json");
    expect(reply.status).toBe(400);
    expect(reply.json).toMatchObject({ jsonrpc: "2.0", id: null, error: { code: -32700 } });
    expect(calls).toEqual([]);
  });

  test("invalid JSON-RPC requests return -32600 with 400", async () => {
    const { api, calls } = stubApi();
    const payloads: unknown[] = [
      [],
      123,
      {},
      { jsonrpc: "1.0", id: 1, method: "ping" },
      { jsonrpc: "2.0", id: 1 },
      { jsonrpc: "2.0", id: true, method: "ping" },
      { jsonrpc: "2.0", id: 1, method: "ping", params: 5 },
    ];
    for (const payload of payloads) {
      const reply = await callRpc(api, payload);
      expect(reply.status).toBe(400);
      expect(reply.json).toMatchObject({ jsonrpc: "2.0", error: { code: -32600 } });
    }
    expect(calls).toEqual([]);
  });
});

describe("MCP lifecycle", () => {
  test("initialize echoes supported protocol versions with server info", async () => {
    const { api, calls } = stubApi();
    for (const version of ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"]) {
      const request = rpcRequest("init-1", "initialize", {
        protocolVersion: version,
        capabilities: {},
        clientInfo: { name: "test", version: "1" },
      });
      const reply = await callRpc(api, request);
      expect(reply.status).toBe(200);
      expect(reply.json).toMatchObject({
        jsonrpc: "2.0",
        id: "init-1",
        result: {
          protocolVersion: version,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "Groovy Cat", version: pkg.version },
        },
      });
    }
    expect(calls).toEqual([]);
  });

  test("initialize replies with the latest supported version otherwise", async () => {
    const { api } = stubApi();
    const unknown = await callRpc(api, rpcRequest(1, "initialize", { protocolVersion: "1999-01-01" }));
    expect(unknown.json).toMatchObject({ id: 1, result: { protocolVersion: "2025-11-25" } });
    const missing = await callRpc(api, rpcRequest(2, "initialize", {}));
    expect(missing.json).toMatchObject({ id: 2, result: { protocolVersion: "2025-11-25" } });
    const result = missing.json?.result as { instructions?: unknown };
    expect(typeof result.instructions).toBe("string");
    expect(result.instructions).not.toBe("");
  });

  test("initialized notification returns 202 with an empty body", async () => {
    const { api, calls } = stubApi();
    const reply = await callRpc(api, { jsonrpc: "2.0", method: "notifications/initialized" });
    expect(reply.status).toBe(202);
    expect(reply.text).toBe("");
    expect(calls).toEqual([]);
  });

  test("ping returns an empty result and echoes the request id", async () => {
    const { api, calls } = stubApi();
    expect((await callRpc(api, rpcRequest(7, "ping"))).json).toEqual({ jsonrpc: "2.0", id: 7, result: {} });
    expect((await callRpc(api, rpcRequest("abc", "ping"))).json).toEqual({ jsonrpc: "2.0", id: "abc", result: {} });
    expect(calls).toEqual([]);
  });

  test("unknown methods return -32601", async () => {
    const { api, calls } = stubApi();
    const reply = await callRpc(api, rpcRequest(9, "resources/list"));
    expect(reply.status).toBe(200);
    expect(reply.json).toMatchObject({ jsonrpc: "2.0", id: 9, error: { code: -32601 } });
    expect(calls).toEqual([]);
  });
});

interface ToolShape {
  name: string;
  title: string;
  description: string;
  annotations: Record<string, boolean>;
  inputSchema: {
    type: string;
    properties: Record<string, Record<string, unknown>>;
    required: string[];
    additionalProperties: boolean;
  };
}

const TOOL_NAMES = [
  "list_guilds",
  "get_status",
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
  "get_stats",
  "get_live",
  "list_servers_channels",
];

interface MappingCase {
  tool: string;
  args: Record<string, unknown>;
  method: Method;
  path: string;
  body?: Record<string, unknown>;
}

async function expectMapping(entry: MappingCase): Promise<void> {
  const result = { echo: entry.tool };
  const { api, calls } = stubApi(() => result);
  const reply = await callRpc(api, toolCall(entry.tool, entry.args));
  expect(reply.status).toBe(200);
  expect(calls).toEqual([{ method: entry.method, path: entry.path, body: entry.body }]);
  expect(reply.json?.result).toEqual({
    content: [{ type: "text", text: JSON.stringify(result) }],
    structuredContent: result,
    isError: false,
  });
}

async function expectInvalidParams(payload: unknown): Promise<void> {
  const { api, calls } = stubApi();
  const reply = await callRpc(api, payload);
  expect(reply.status).toBe(200);
  expect(reply.json?.error?.code).toBe(-32602);
  expect(calls).toEqual([]);
}

// The model sees a tool error and can correct its arguments; a protocol error may never reach it.
async function expectInvalidArguments(payload: unknown): Promise<void> {
  const { api, calls } = stubApi();
  const reply = await callRpc(api, payload);
  expect(reply.status).toBe(200);
  expect(reply.json?.error).toBeUndefined();
  expect(reply.json?.result).toMatchObject({ isError: true, content: [{ type: "text", text: expect.stringMatching(/^INVALID_ARGUMENTS: ./) as string }] });
  expect(calls).toEqual([]);
}

describe("MCP tool listing", () => {
  test("tools/list exposes every stable tool with schemas", async () => {
    const { api, calls } = stubApi();
    const reply = await callRpc(api, rpcRequest(1, "tools/list"));
    const result = reply.json?.result as { tools: ToolShape[] };
    expect(result.tools.map((tool) => tool.name).sort()).toEqual([...TOOL_NAMES].sort());
    expect(mcpTools().map((tool) => tool.name)).toEqual(result.tools.map((tool) => tool.name));
    for (const tool of result.tools) {
      expect(tool.description.length).toBeGreaterThan(10);
      expect(tool.inputSchema).toMatchObject({ type: "object", additionalProperties: false });
    }
    const byName = new Map(result.tools.map((tool) => [tool.name, tool]));
    expect(byName.get("play")?.inputSchema.required).toEqual(["guild_id", "query"]);
    expect(byName.get("set_loop")?.inputSchema.properties.mode?.enum).toEqual(["off", "track", "queue"]);
    expect(byName.get("set_volume")?.inputSchema.properties.level).toMatchObject({ type: "integer", minimum: 0, maximum: 100 });
    expect(byName.get("jump_to")?.inputSchema.properties.index).toMatchObject({ type: "integer", minimum: 0 });
    expect(calls).toEqual([]);
  });
});

describe("MCP tool annotations", () => {
  const marked = (hint: string, value: boolean): string[] =>
    mcpTools()
      .filter((tool) => Object.entries(tool.annotations).some(([name, set]) => name === hint && set === value))
      .map((tool) => tool.name);

  test("every tool has a title and says what it does to the bot", async () => {
    const { api } = stubApi();
    const { tools } = (await callRpc(api, rpcRequest(1, "tools/list"))).json?.result as { tools: ToolShape[] };
    expect(new Set(tools.map((tool) => tool.title)).size).toBe(TOOL_NAMES.length);
    for (const tool of tools) {
      expect(tool.title).toMatch(/^[A-Z]/);
      expect(Object.keys(tool.annotations).sort()).toEqual(["destructiveHint", "idempotentHint", "openWorldHint", "readOnlyHint"]);
    }
  });

  test("reads are read-only, what loses or reorders music is destructive, and only what adds music reaches outside", () => {
    expect(marked("readOnlyHint", true)).toEqual([
      "list_guilds",
      "get_status",
      "get_live",
      "list_servers_channels",
      "get_stats",
      "list_channels",
      "get_player",
      "get_queue",
      "get_history",
    ]);
    expect(marked("destructiveHint", true)).toEqual(["skip", "back", "stop", "shuffle", "clear_queue", "jump_to"]);
    expect(marked("idempotentHint", false)).toEqual(["play", "skip", "back", "shuffle", "jump_to", "start_radio"]);
    expect(marked("openWorldHint", true)).toEqual(["play", "start_radio"]);
  });
});

describe("MCP read tools", () => {
  test("maps read tools to their exact API routes", async () => {
    const cases: MappingCase[] = [
      { tool: "list_guilds", args: {}, method: "GET", path: "/guilds" },
      { tool: "get_status", args: {}, method: "GET", path: "/status" },
      { tool: "get_live", args: {}, method: "GET", path: "/live" },
      { tool: "list_servers_channels", args: {}, method: "GET", path: "/channels" },
      { tool: "get_stats", args: {}, method: "GET", path: "/stats" },
      { tool: "get_stats", args: { guild_id: GUILD_ID }, method: "GET", path: `/guilds/${GUILD_ID}/stats` },
      { tool: "list_channels", args: { guild_id: GUILD_ID }, method: "GET", path: `/guilds/${GUILD_ID}/channels` },
      { tool: "get_player", args: { guild_id: GUILD_ID }, method: "GET", path: `/guilds/${GUILD_ID}/player` },
      { tool: "get_queue", args: { guild_id: GUILD_ID }, method: "GET", path: `/guilds/${GUILD_ID}/queue` },
      { tool: "get_history", args: { guild_id: GUILD_ID }, method: "GET", path: `/guilds/${GUILD_ID}/history` },
    ];
    for (const entry of cases) await expectMapping(entry);
  });

  test("percent-encodes guild_id in the API path", async () => {
    const { api, calls } = stubApi();
    await callRpc(api, toolCall("get_player", { guild_id: "a/b c" }));
    expect(calls).toEqual([{ method: "GET", path: "/guilds/a%2Fb%20c/player", body: undefined }]);
  });

  test("accepts omitted arguments for a tool without arguments", async () => {
    const { api, calls } = stubApi(() => ({ guilds: [] }));
    const reply = await callRpc(api, rpcRequest(1, "tools/call", { name: "list_guilds" }));
    expect(reply.json?.error).toBeUndefined();
    expect(reply.json).toMatchObject({ result: { structuredContent: { guilds: [] }, isError: false } });
    expect(calls).toEqual([{ method: "GET", path: "/guilds", body: undefined }]);
  });
});

describe("MCP action tools", () => {
  test("maps playback controls to their exact POST routes", async () => {
    const actions = ["pause", "resume", "skip", "back", "stop", "shuffle"];
    const cases: MappingCase[] = actions.map((action) => ({
      tool: action,
      args: { guild_id: GUILD_ID },
      method: "POST",
      path: `/guilds/${GUILD_ID}/${action}`,
    }));
    for (const entry of cases) await expectMapping(entry);
  });

  test("maps play and setting tools with snake_case converted to camelCase", async () => {
    const cases: MappingCase[] = [
      { tool: "play", args: { guild_id: GUILD_ID, query: "song" }, method: "POST", path: `/guilds/${GUILD_ID}/play`, body: { query: "song" } },
      {
        tool: "play",
        args: { guild_id: GUILD_ID, query: "song", channel_id: "555", next: true },
        method: "POST",
        path: `/guilds/${GUILD_ID}/play`,
        body: { query: "song", channelId: "555", next: true },
      },
      {
        tool: "play",
        args: { guild_id: GUILD_ID, query: "song", next: false },
        method: "POST",
        path: `/guilds/${GUILD_ID}/play`,
        body: { query: "song", next: false },
      },
      { tool: "set_loop", args: { guild_id: GUILD_ID, mode: "queue" }, method: "POST", path: `/guilds/${GUILD_ID}/loop`, body: { mode: "queue" } },
      { tool: "set_volume", args: { guild_id: GUILD_ID, level: 42 }, method: "POST", path: `/guilds/${GUILD_ID}/volume`, body: { level: 42 } },
      { tool: "clear_queue", args: { guild_id: GUILD_ID }, method: "POST", path: `/guilds/${GUILD_ID}/clear` },
      { tool: "set_autoplay", args: { guild_id: GUILD_ID, enabled: false }, method: "POST", path: `/guilds/${GUILD_ID}/autoplay`, body: { enabled: false } },
      { tool: "jump_to", args: { guild_id: GUILD_ID, index: 3 }, method: "POST", path: `/guilds/${GUILD_ID}/jump`, body: { index: 3 } },
      { tool: "seek", args: { guild_id: GUILD_ID, position_ms: 90_000 }, method: "POST", path: `/guilds/${GUILD_ID}/seek`, body: { positionMs: 90_000 } },
      {
        tool: "seek",
        args: { guild_id: GUILD_ID, position_ms: 90_000, track_uri: "https://example.com/a" },
        method: "POST",
        path: `/guilds/${GUILD_ID}/seek`,
        body: { positionMs: 90_000, trackUri: "https://example.com/a" },
      },
      { tool: "start_radio", args: { guild_id: GUILD_ID }, method: "POST", path: `/guilds/${GUILD_ID}/radio` },
    ];
    for (const entry of cases) await expectMapping(entry);
  });
});

describe("MCP tool validation", () => {
  test("rejects invalid or missing tool names with -32602", async () => {
    for (const params of [{}, { name: "" }, { name: 7 }, { name: "nope", arguments: {} }]) {
      await expectInvalidParams(rpcRequest(1, "tools/call", params));
    }
  });

  test("rejects invalid guild_id values with a tool error", async () => {
    for (const guildId of ["", 123, null, true]) {
      await expectInvalidArguments(toolCall("get_player", { guild_id: guildId }));
    }
    await expectInvalidArguments(toolCall("get_player", {}));
  });

  test("rejects arguments that are not an object with -32602", async () => {
    for (const args of [null, [], "x"]) await expectInvalidParams(toolCall("list_guilds", args));
  });

  test("rejects malformed tool arguments with a tool error", async () => {
    const cases: [string, unknown][] = [
      ["list_guilds", { extra: 1 }],
      ["play", { guild_id: GUILD_ID }],
      ["play", { guild_id: GUILD_ID, query: "" }],
      ["play", { guild_id: GUILD_ID, query: "a".repeat(501) }],
      ["play", { guild_id: GUILD_ID, query: 1 }],
      ["play", { guild_id: GUILD_ID, query: "x", next: "yes" }],
      ["play", { guild_id: GUILD_ID, query: "x", channel_id: "" }],
      ["play", { guild_id: GUILD_ID, query: "x", channel_id: "a".repeat(33) }],
      ["play", { guild_id: GUILD_ID, query: "x", unknown: true }],
      ["set_loop", { guild_id: GUILD_ID, mode: "all" }],
      ["set_loop", { guild_id: GUILD_ID }],
      ["set_volume", { guild_id: GUILD_ID, level: 101 }],
      ["set_volume", { guild_id: GUILD_ID, level: -1 }],
      ["set_volume", { guild_id: GUILD_ID, level: 1.5 }],
      ["set_volume", { guild_id: GUILD_ID, level: "50" }],
      ["set_autoplay", { guild_id: GUILD_ID, enabled: "true" }],
      ["jump_to", { guild_id: GUILD_ID, index: -1 }],
      ["jump_to", { guild_id: GUILD_ID, index: 1.5 }],
      ["jump_to", { guild_id: GUILD_ID, index: "1" }],
      ["seek", { guild_id: GUILD_ID }],
      ["seek", { guild_id: GUILD_ID, position_ms: -1 }],
      ["seek", { guild_id: GUILD_ID, position_ms: "1:30" }],
    ];
    for (const [name, args] of cases) await expectInvalidArguments(toolCall(name, args));
  });
});

describe("MCP tool boundaries", () => {
  test("accepts boundary argument values", async () => {
    const cases: [string, Record<string, unknown>][] = [
      ["set_volume", { guild_id: GUILD_ID, level: 0 }],
      ["set_volume", { guild_id: GUILD_ID, level: 100 }],
      ["jump_to", { guild_id: GUILD_ID, index: 0 }],
      ["play", { guild_id: GUILD_ID, query: "x".repeat(500), channel_id: "c".repeat(32) }],
    ];
    for (const [name, args] of cases) {
      const { api, calls } = stubApi();
      const reply = await callRpc(api, toolCall(name, args));
      expect(reply.json?.error).toBeUndefined();
      expect(calls).toHaveLength(1);
    }
  });
});

describe("MCP tool results", () => {
  test("API errors become isError tool results, not protocol errors", async () => {
    const returned = stubApi(() => ({ status: 409, code: "NOTHING_PLAYING", message: "Nothing is playing" }));
    const reply = await callRpc(returned.api, toolCall("pause", { guild_id: GUILD_ID }));
    expect(reply.status).toBe(200);
    expect(reply.json?.error).toBeUndefined();
    expect(reply.json?.result).toEqual({
      content: [{ type: "text", text: "NOTHING_PLAYING: Nothing is playing" }],
      isError: true,
    });
  });

  test("thrown API errors and unexpected errors become isError tool results", async () => {
    const thrown = stubApi(() => {
      throw Object.assign(new Error("Lavalink is offline"), { status: 503, code: "LAVALINK_UNAVAILABLE" });
    });
    const caught = await callRpc(thrown.api, toolCall("play", { guild_id: GUILD_ID, query: "x" }));
    expect(caught.status).toBe(200);
    expect(caught.json?.result).toEqual({
      content: [{ type: "text", text: "LAVALINK_UNAVAILABLE: Lavalink is offline" }],
      isError: true,
    });
    const broken = stubApi(() => {
      throw new Error("boom");
    });
    const failed = await callRpc(broken.api, toolCall("list_guilds", {}));
    expect(failed.json?.result).toEqual({
      content: [{ type: "text", text: "INTERNAL: boom" }],
      isError: true,
    });
  });
});

const CURRENT = "2026-07-28";
const META = {
  "io.modelcontextprotocol/protocolVersion": CURRENT,
  "io.modelcontextprotocol/clientCapabilities": {},
  "io.modelcontextprotocol/clientInfo": { name: "test", version: "1" },
};
const SERVER_META = { "io.modelcontextprotocol/serverInfo": { name: "Groovy Cat", version: pkg.version } };

// A request of the current revision: no handshake, the version in the body and in the headers.
function currentRpc(api: McpApi, method: string, params: Record<string, unknown> = {}, headers: Record<string, string> = {}) {
  const name = typeof params.name === "string" ? { "mcp-name": params.name } : undefined;
  const standard = { "mcp-protocol-version": CURRENT, "mcp-method": method, ...name };
  return callRpc(api, rpcRequest(1, method, { _meta: META, ...params }), { ...standard, ...headers });
}

describe("MCP revision 2026-07-28", () => {
  test("server/discover names the versions, the capabilities and the server", async () => {
    const reply = await currentRpc(stubApi().api, "server/discover");
    expect(reply.status).toBe(200);
    expect(reply.json?.result).toEqual({
      resultType: "complete",
      supportedVersions: VERSIONS,
      capabilities: { tools: { listChanged: false } },
      instructions: expect.any(String) as string,
      ttlMs: 3_600_000,
      cacheScope: "public",
      _meta: SERVER_META,
    });
  });

  test("tools/list may be cached, and a tool call has a complete result", async () => {
    const { api, calls } = stubApi();
    const list = await currentRpc(api, "tools/list");
    expect(list.json?.result).toMatchObject({ resultType: "complete", ttlMs: 3_600_000, cacheScope: "public", _meta: SERVER_META });
    const call = await currentRpc(api, "tools/call", { name: "get_player", arguments: { guild_id: GUILD_ID } });
    expect(call.json?.result).toEqual({
      resultType: "complete",
      content: [{ type: "text", text: '{"ok":true}' }],
      structuredContent: { ok: true },
      isError: false,
      _meta: SERVER_META,
    });
    expect(calls).toHaveLength(1);
  });

  test("the handshake and ping are gone: unknown methods are a 404", async () => {
    for (const method of ["initialize", "ping", "resources/list"]) {
      const reply = await currentRpc(stubApi().api, method);
      expect([method, reply.status, reply.json?.error?.code]).toEqual([method, 404, -32601]);
    }
  });

  test("older revisions keep results without the new fields, and have no server/discover", async () => {
    const { api } = stubApi();
    const list = await callRpc(api, rpcRequest(1, "tools/list"), { "mcp-protocol-version": "2025-11-25" });
    expect(Object.keys(list.json?.result as object)).toEqual(["tools"]);
    expect((await callRpc(api, rpcRequest(1, "server/discover"))).json?.error?.code).toBe(-32601);
  });
});

describe("MCP revision 2026-07-28 validation", () => {
  test("a request without its version or client capabilities is refused", async () => {
    const { api, calls } = stubApi();
    for (const missing of ["io.modelcontextprotocol/protocolVersion", "io.modelcontextprotocol/clientCapabilities"]) {
      const meta = Object.fromEntries(Object.entries(META).filter(([key]) => key !== missing));
      const reply = await currentRpc(api, "tools/call", { name: "list_guilds", _meta: meta });
      expect([missing, reply.status, reply.json?.error?.code]).toEqual([missing, 400, -32602]);
    }
    expect(calls).toEqual([]);
  });

  test("headers that are missing or contradict the body are refused before acting", async () => {
    const { api, calls } = stubApi();
    const call = { name: "stop", arguments: { guild_id: GUILD_ID } };
    const replies = [
      await currentRpc(api, "tools/call", call, { "mcp-name": "get_player" }),
      await currentRpc(api, "tools/call", call, { "mcp-method": "tools/list" }),
      await currentRpc(api, "tools/call", call, { "mcp-protocol-version": "2025-11-25" }),
      await callRpc(api, rpcRequest(1, "tools/call", { _meta: META, ...call })),
      await callRpc(api, rpcRequest(1, "tools/call", { _meta: META, ...call }), { "mcp-protocol-version": CURRENT, "mcp-method": "tools/call" }),
    ];
    for (const reply of replies) expect([reply.status, reply.json?.id, reply.json?.error?.code]).toEqual([400, 1, -32020]);
    expect(calls).toEqual([]);
  });

  test("a base64 tool name in the header is decoded", async () => {
    const { api, calls } = stubApi();
    const header = `=?base64?${Buffer.from("list_guilds").toString("base64")}?=`;
    expect((await currentRpc(api, "tools/call", { name: "list_guilds" }, { "mcp-name": header })).status).toBe(200);
    expect(calls).toHaveLength(1);
  });

  test("a version the server does not know is refused with the ones it does", async () => {
    const future = { ...META, "io.modelcontextprotocol/protocolVersion": "2099-01-01" };
    const reply = await currentRpc(stubApi().api, "tools/list", { _meta: future }, { "mcp-protocol-version": "2099-01-01" });
    expect(reply.status).toBe(400);
    expect(reply.json).toMatchObject({ id: 1, error: { code: -32022, data: { supported: VERSIONS, requested: "2099-01-01" } } });
  });
});
