// Stateless Streamable HTTP MCP endpoint: one JSON-RPC 2.0 message over the shared web API.
import pkg from "../../package.json";

export type McpApi = {
  call(method: "GET" | "POST", path: string, body?: Record<string, unknown>): Promise<unknown>;
};

export interface JsonSchemaProperty {
  type: "string" | "integer" | "boolean";
  description: string;
  enum?: readonly string[];
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
}

export interface ToolDef {
  name: string;
  description: string;
  inputSchema: {
    type: "object";
    properties: Record<string, JsonSchemaProperty>;
    required: string[];
    additionalProperties: false;
  };
}

type ApiMethod = "GET" | "POST";

interface ApiRequest {
  method: ApiMethod;
  path: string;
  body?: Record<string, unknown>;
}

interface ToolSpec extends ToolDef {
  request: (args: Record<string, unknown>) => ApiRequest;
}

interface ToolOptions {
  name: string;
  description: string;
  properties?: Record<string, JsonSchemaProperty>;
  required?: string[];
  request: ToolSpec["request"];
}

function defineTool({ name, description, properties = {}, required = [], request }: ToolOptions): ToolSpec {
  return {
    name,
    description,
    inputSchema: { type: "object", properties, required, additionalProperties: false },
    request,
  };
}

const GUILD_ID_PROP: JsonSchemaProperty = {
  type: "string",
  minLength: 1,
  description: "Guild id from list_guilds.",
};

const CHANNEL_ID_PROP: JsonSchemaProperty = {
  type: "string",
  minLength: 1,
  maxLength: 32,
  description:
    "Voice channel id from list_channels. Use it when the bot is not in voice: play joins this channel. Refused if the bot is already in another voice channel.",
};

const GUILD_ONLY: Record<string, JsonSchemaProperty> = { guild_id: GUILD_ID_PROP };

const PLAY_PROPERTIES: Record<string, JsonSchemaProperty> = {
  guild_id: GUILD_ID_PROP,
  query: { type: "string", minLength: 1, maxLength: 500, description: "Search query or supported URL to play." },
  channel_id: CHANNEL_ID_PROP,
  next: { type: "boolean", description: "If true, add the track next in the queue instead of at the end." },
};

const LOOP_PROPERTIES: Record<string, JsonSchemaProperty> = {
  guild_id: GUILD_ID_PROP,
  mode: { type: "string", enum: ["off", "track", "queue"], description: "Loop mode: off, track or queue." },
};

const VOLUME_PROPERTIES: Record<string, JsonSchemaProperty> = {
  guild_id: GUILD_ID_PROP,
  level: { type: "integer", minimum: 0, maximum: 100, description: "Volume from 0 to 100." },
};

const AUTOPLAY_PROPERTIES: Record<string, JsonSchemaProperty> = {
  guild_id: GUILD_ID_PROP,
  enabled: { type: "boolean", description: "Whether autoplay is enabled." },
};

const JUMP_PROPERTIES: Record<string, JsonSchemaProperty> = {
  guild_id: GUILD_ID_PROP,
  index: { type: "integer", minimum: 0, description: "Zero-based queue index from get_queue." },
};

function guildPath(args: Record<string, unknown>, suffix: string): string {
  return `/guilds/${encodeURIComponent(args.guild_id as string)}${suffix}`;
}

function playBody(args: Record<string, unknown>): Record<string, unknown> {
  const body: Record<string, unknown> = { query: args.query };
  if (args.channel_id !== undefined) body.channelId = args.channel_id;
  if (args.next !== undefined) body.next = args.next;
  return body;
}

const TOOL_SPECS: readonly ToolSpec[] = [
  defineTool({
    name: "list_guilds",
    description:
      "Lists the Discord guilds the bot is in, with ids, names and playing state. Call this first to get guild_id values.",
    request: () => ({ method: "GET", path: "/guilds" }),
  }),
  defineTool({
    name: "get_status",
    description:
      "Shows bot and Lavalink diagnostics: uptime, ping, guild count, Lavalink connection, poToken and plugin status.",
    request: () => ({ method: "GET", path: "/status" }),
  }),
  defineTool({
    name: "list_channels",
    description:
      "Lists the voice channels the bot can see in a guild, with listeners, full and joinable state. Pass a returned id as channel_id to play when the bot is not in voice.",
    properties: GUILD_ONLY,
    required: ["guild_id"],
    request: (args) => ({ method: "GET", path: guildPath(args, "/channels") }),
  }),
  defineTool({
    name: "get_player",
    description:
      "Shows the guild's player: current track, playing or paused, position, volume, loop mode, autoplay and queue length.",
    properties: GUILD_ONLY,
    required: ["guild_id"],
    request: (args) => ({ method: "GET", path: guildPath(args, "/player") }),
  }),
  defineTool({
    name: "get_queue",
    description: "Lists the tracks queued in the guild's player in play order. Indices are zero-based for jump_to.",
    properties: GUILD_ONLY,
    required: ["guild_id"],
    request: (args) => ({ method: "GET", path: guildPath(args, "/queue") }),
  }),
  defineTool({
    name: "get_history",
    description: "Lists recently played tracks for the guild, newest first.",
    properties: GUILD_ONLY,
    required: ["guild_id"],
    request: (args) => ({ method: "GET", path: guildPath(args, "/history") }),
  }),
  defineTool({
    name: "play",
    description:
      "Searches for a query or URL and queues the result in the guild. Pass channel_id from list_channels when the bot is not in voice: it joins that channel. If the bot is already in another voice channel, channel_id is refused and the player is never moved. Set next to true to play it next.",
    properties: PLAY_PROPERTIES,
    required: ["guild_id", "query"],
    request: (args) => ({ method: "POST", path: guildPath(args, "/play"), body: playBody(args) }),
  }),
  defineTool({
    name: "pause",
    description: "Pauses the current track in the guild.",
    properties: GUILD_ONLY,
    required: ["guild_id"],
    request: (args) => ({ method: "POST", path: guildPath(args, "/pause") }),
  }),
  defineTool({
    name: "resume",
    description: "Resumes playback in the guild.",
    properties: GUILD_ONLY,
    required: ["guild_id"],
    request: (args) => ({ method: "POST", path: guildPath(args, "/resume") }),
  }),
  defineTool({
    name: "skip",
    description: "Skips the current track in the guild.",
    properties: GUILD_ONLY,
    required: ["guild_id"],
    request: (args) => ({ method: "POST", path: guildPath(args, "/skip") }),
  }),
  defineTool({
    name: "back",
    description: "Plays the previous track in the guild.",
    properties: GUILD_ONLY,
    required: ["guild_id"],
    request: (args) => ({ method: "POST", path: guildPath(args, "/back") }),
  }),
  defineTool({
    name: "stop",
    description:
      "Stops playback, clears the queue and leaves the voice channel, unless the guild is always-on. This is destructive.",
    properties: GUILD_ONLY,
    required: ["guild_id"],
    request: (args) => ({ method: "POST", path: guildPath(args, "/stop") }),
  }),
  defineTool({
    name: "shuffle",
    description: "Shuffles the queued tracks in the guild.",
    properties: GUILD_ONLY,
    required: ["guild_id"],
    request: (args) => ({ method: "POST", path: guildPath(args, "/shuffle") }),
  }),
  defineTool({
    name: "set_loop",
    description: "Sets the loop mode for the guild: off, track or queue.",
    properties: LOOP_PROPERTIES,
    required: ["guild_id", "mode"],
    request: (args) => ({ method: "POST", path: guildPath(args, "/loop"), body: { mode: args.mode } }),
  }),
  defineTool({
    name: "set_volume",
    description: "Sets the player volume in the guild from 0 to 100.",
    properties: VOLUME_PROPERTIES,
    required: ["guild_id", "level"],
    request: (args) => ({ method: "POST", path: guildPath(args, "/volume"), body: { level: args.level } }),
  }),
  defineTool({
    name: "clear_queue",
    description: "Clears the queued tracks in the guild without stopping the current track.",
    properties: GUILD_ONLY,
    required: ["guild_id"],
    request: (args) => ({ method: "POST", path: guildPath(args, "/clear") }),
  }),
  defineTool({
    name: "set_autoplay",
    description: "Turns autoplay for the guild on or off. When enabled, similar tracks are queued after the queue ends.",
    properties: AUTOPLAY_PROPERTIES,
    required: ["guild_id", "enabled"],
    request: (args) => ({
      method: "POST",
      path: guildPath(args, "/autoplay"),
      body: { enabled: args.enabled },
    }),
  }),
  defineTool({
    name: "jump_to",
    description: "Jumps to a queued track by its zero-based index from get_queue and plays it.",
    properties: JUMP_PROPERTIES,
    required: ["guild_id", "index"],
    request: (args) => ({ method: "POST", path: guildPath(args, "/jump"), body: { index: args.index } }),
  }),
];

export function mcpTools(): ToolDef[] {
  return TOOL_SPECS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema }));
}

const PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"] as const;
const LATEST_PROTOCOL_VERSION = "2025-06-18";
const INSTRUCTIONS =
  "BeatDock controls a Discord music bot. Call list_guilds to find guild_id values, then list_channels or get_player. Pass channel_id from list_channels to play when the bot is not in voice. stop clears the queue and leaves voice.";

type JsonRpcId = string | number | null;

interface ParsedMessage {
  method: string;
  hasId: boolean;
  id: JsonRpcId;
  params: unknown;
}

interface ToolResult {
  content: { type: "text"; text: string }[];
  structuredContent?: unknown;
  isError: boolean;
}

interface ApiErrorShape {
  status: number;
  code: string;
  message: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isJsonRpcId(value: unknown): value is JsonRpcId {
  return value === null || typeof value === "string" || typeof value === "number";
}

function errorResponse(id: JsonRpcId, code: number, message: string, status = 200): Response {
  return Response.json({ jsonrpc: "2.0", id, error: { code, message } }, { status });
}

function resultResponse(id: JsonRpcId, result: unknown): Response {
  return Response.json({ jsonrpc: "2.0", id, result });
}

type ParseOutcome = { ok: true; message: ParsedMessage } | { ok: false; response: Response };

function reject(id: JsonRpcId, message: string): ParseOutcome {
  return { ok: false, response: errorResponse(id, -32600, message, 400) };
}

function validParams(params: unknown): boolean {
  return params === undefined || (typeof params === "object" && params !== null);
}

function parseMessage(raw: unknown): ParseOutcome {
  if (!isRecord(raw)) return reject(null, "Invalid Request");
  const { jsonrpc, method, params } = raw;
  if (jsonrpc !== "2.0" || typeof method !== "string" || method.length === 0) return reject(null, "Invalid Request");
  const hasId = Object.hasOwn(raw, "id");
  const id = hasId ? raw.id : null;
  if (!isJsonRpcId(id)) return reject(null, "Invalid Request");
  if (!validParams(params)) return reject(id, "Invalid Request");
  return { ok: true, message: { method, hasId, id, params } };
}

async function readMessage(request: Request): Promise<ParseOutcome> {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return { ok: false, response: errorResponse(null, -32700, "Parse error", 400) };
  }
  return parseMessage(raw);
}

function propertyProblem(prop: JsonSchemaProperty, value: unknown): string | undefined {
  if (prop.type === "boolean") return typeof value === "boolean" ? undefined : "must be a boolean";
  if (prop.type === "integer") return integerProblem(prop, value);
  return stringProblem(prop, value);
}

function stringProblem(prop: JsonSchemaProperty, value: unknown): string | undefined {
  if (typeof value !== "string") return "must be a string";
  if (prop.enum && !prop.enum.includes(value)) return `must be one of ${prop.enum.join(", ")}`;
  if (prop.minLength !== undefined && value.length < prop.minLength) return "is too short";
  if (prop.maxLength !== undefined && value.length > prop.maxLength) return "is too long";
  return undefined;
}

function integerProblem(prop: JsonSchemaProperty, value: unknown): string | undefined {
  if (typeof value !== "number" || !Number.isInteger(value)) return "must be an integer";
  if (prop.minimum !== undefined && value < prop.minimum) return `must be at least ${prop.minimum}`;
  if (prop.maximum !== undefined && value > prop.maximum) return `must be at most ${prop.maximum}`;
  return undefined;
}

function valueProblem(properties: Record<string, JsonSchemaProperty>, name: string, value: unknown): string | undefined {
  const prop = Object.hasOwn(properties, name) ? properties[name] : undefined;
  if (!prop) return `${name} is not a known property`;
  const problem = propertyProblem(prop, value);
  return problem === undefined ? undefined : `${name} ${problem}`;
}

type Validation = { ok: true; args: Record<string, unknown> } | { ok: false; problem: string };

function validateArgs(tool: ToolSpec, args: unknown): Validation {
  if (!isRecord(args)) return { ok: false, problem: "arguments must be an object" };
  const { properties, required } = tool.inputSchema;
  const missing = required.find((name) => !Object.hasOwn(args, name));
  if (missing) return { ok: false, problem: `${missing} is required` };
  for (const [name, value] of Object.entries(args)) {
    const problem = valueProblem(properties, name, value);
    if (problem) return { ok: false, problem };
  }
  return { ok: true, args };
}

function isApiError(value: unknown): value is ApiErrorShape {
  if (!isRecord(value)) return false;
  return typeof value.status === "number" && typeof value.code === "string" && typeof value.message === "string";
}

function toolSuccess(result: unknown): ToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(result) ?? "null" }],
    structuredContent: result,
    isError: false,
  };
}

function toolError(code: string, message: string): ToolResult {
  return { content: [{ type: "text", text: `${code}: ${message}` }], isError: true };
}

function thrownToolError(error: unknown): ToolResult {
  if (isApiError(error)) return toolError(error.code, error.message);
  const message = error instanceof Error ? error.message : "Unexpected error";
  return toolError("INTERNAL", message);
}

async function callTool(tool: ToolSpec, args: Record<string, unknown>, api: McpApi): Promise<ToolResult> {
  const request = tool.request(args);
  try {
    const result = await api.call(request.method, request.path, request.body);
    return isApiError(result) ? toolError(result.code, result.message) : toolSuccess(result);
  } catch (error) {
    return thrownToolError(error);
  }
}

function isSupportedVersion(version: string): boolean {
  return PROTOCOL_VERSIONS.some((supported) => supported === version);
}

function initializeResult(params: unknown): unknown {
  const requested = isRecord(params) ? params.protocolVersion : undefined;
  const supported = typeof requested === "string" && isSupportedVersion(requested);
  return {
    protocolVersion: supported ? requested : LATEST_PROTOCOL_VERSION,
    capabilities: { tools: { listChanged: false } },
    serverInfo: { name: "beatdock", version: pkg.version },
    instructions: INSTRUCTIONS,
  };
}

async function callToolRequest(id: JsonRpcId, params: unknown, api: McpApi): Promise<Response> {
  if (!isRecord(params)) return errorResponse(id, -32602, "Invalid params: params must be an object");
  const { name } = params;
  if (typeof name !== "string" || name.length === 0) {
    return errorResponse(id, -32602, "Invalid params: name must be a non-empty string");
  }
  const tool = TOOL_SPECS.find((entry) => entry.name === name);
  if (!tool) return errorResponse(id, -32602, `Unknown tool: ${name}`);
  const args = params.arguments === undefined ? {} : params.arguments;
  const validation = validateArgs(tool, args);
  if (!validation.ok) return errorResponse(id, -32602, `Invalid params: ${validation.problem}`);
  return resultResponse(id, await callTool(tool, validation.args, api));
}

async function dispatchMessage(message: ParsedMessage, api: McpApi): Promise<Response> {
  if (!message.hasId) return new Response(null, { status: 202 });
  const { id, method, params } = message;
  if (method === "initialize") return resultResponse(id, initializeResult(params));
  if (method === "ping") return resultResponse(id, {});
  if (method === "tools/list") return resultResponse(id, { tools: mcpTools() });
  if (method === "tools/call") return callToolRequest(id, params, api);
  return errorResponse(id, -32601, `Method not found: ${method}`);
}

function protocolVersionProblem(request: Request): string | undefined {
  const header = request.headers.get("mcp-protocol-version");
  if (header === null || isSupportedVersion(header)) return undefined;
  return `Unsupported MCP-Protocol-Version: ${header}`;
}

export async function handleMcp(request: Request, api: McpApi): Promise<Response> {
  if (request.method !== "POST") {
    return Response.json(
      { error: { code: "METHOD_NOT_ALLOWED", message: "Only POST is supported" } },
      { status: 405, headers: { allow: "POST" } },
    );
  }
  const origin = request.headers.get("origin");
  if (origin !== null && origin !== new URL(request.url).origin) {
    return Response.json({ error: { code: "FORBIDDEN_ORIGIN", message: "Origin not allowed" } }, { status: 403 });
  }
  const versionProblem = protocolVersionProblem(request);
  if (versionProblem) return errorResponse(null, -32600, versionProblem, 400);
  const parsed = await readMessage(request);
  if (!parsed.ok) return parsed.response;
  return dispatchMessage(parsed.message, api);
}
