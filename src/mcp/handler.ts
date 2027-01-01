// Stateless Streamable HTTP MCP endpoint: one JSON-RPC 2.0 message over the shared web API.
import { bodyVersion, isRecord, MODERN_VERSION, modernProblem, modernResult, type RpcError, serverInfo } from "./modern.ts";

export type McpApi = {
  // What the server calls itself.
  readonly botName: string;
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

// What a client may tell its user before it calls the tool.
interface ToolAnnotations {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
}

export interface ToolDef {
  name: string;
  title: string;
  description: string;
  annotations: ToolAnnotations;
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
  title: string;
  description: string;
  annotations: ToolAnnotations;
  properties?: Record<string, JsonSchemaProperty>;
  required?: string[];
  request: ToolSpec["request"];
}

const READ: ToolAnnotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
// Sets something to a value: doing it again changes nothing.
const SETTING: ToolAnnotations = { ...READ, readOnlyHint: false };
// Loses or reorders music.
const DESTRUCTIVE: ToolAnnotations = { ...SETTING, destructiveHint: true };
const DESTRUCTIVE_EACH_TIME: ToolAnnotations = { ...DESTRUCTIVE, idempotentHint: false };
// Adds to the queue what it finds on YouTube and the like.
const ADDS_FROM_OUTSIDE: ToolAnnotations = { ...SETTING, idempotentHint: false, openWorldHint: true };

function defineTool({ name, title, description, annotations, properties = {}, required = [], request }: ToolOptions): ToolSpec {
  return {
    name,
    title,
    description,
    annotations,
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

const SEEK_PROPERTIES: Record<string, JsonSchemaProperty> = {
  guild_id: GUILD_ID_PROP,
  position_ms: { type: "integer", minimum: 0, description: "Position from the start of the track, in milliseconds. 90000 is 1:30." },
  track_uri: { type: "string", description: "Only move if this is still the current track: its uri from get_player." },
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
    title: "List servers",
    annotations: READ,
    description:
      "Lists the Discord guilds the bot is in, with ids, names and playing state. Call this first to get guild_id values.",
    request: () => ({ method: "GET", path: "/guilds" }),
  }),
  defineTool({
    name: "get_status",
    title: "Bot status",
    annotations: READ,
    description:
      "Shows bot and Lavalink diagnostics: uptime, ping, guild count, Lavalink connection, poToken and plugin status.",
    request: () => ({ method: "GET", path: "/status" }),
  }),
  defineTool({
    name: "get_live",
    title: "What every server plays",
    annotations: READ,
    description:
      "Lists every guild with a current track: the player, the voice channel and the people listening, each with name and deaf state.",
    request: () => ({ method: "GET", path: "/live" }),
  }),
  defineTool({
    name: "list_servers_channels",
    title: "List every server's voice channels",
    annotations: READ,
    description:
      "Lists every guild with its member count, the channel the bot is in and the voice channels it can see, with the people in each. Use it to find where somebody is; use list_channels for a single guild.",
    request: () => ({ method: "GET", path: "/channels" }),
  }),
  defineTool({
    name: "get_stats",
    title: "Playback statistics",
    annotations: READ,
    description:
      "Adds up the last 30 days: plays, total length of the tracks, plays per hour, and the top 5 tracks, artists, people and sources. Without guild_id it covers every guild and leaves the people out.",
    properties: GUILD_ONLY,
    request: (args) => ({ method: "GET", path: args.guild_id === undefined ? "/stats" : guildPath(args, "/stats") }),
  }),
  defineTool({
    name: "list_channels",
    title: "List voice channels",
    annotations: READ,
    description:
      "Lists the voice channels the bot can see in a guild, with listeners, full and joinable state. Pass a returned id as channel_id to play when the bot is not in voice.",
    properties: GUILD_ONLY,
    required: ["guild_id"],
    request: (args) => ({ method: "GET", path: guildPath(args, "/channels") }),
  }),
  defineTool({
    name: "get_player",
    title: "Now playing",
    annotations: READ,
    description:
      "Shows the guild's player: current track, playing or paused, position, volume, loop mode, autoplay and queue length.",
    properties: GUILD_ONLY,
    required: ["guild_id"],
    request: (args) => ({ method: "GET", path: guildPath(args, "/player") }),
  }),
  defineTool({
    name: "get_queue",
    title: "Show the queue",
    annotations: READ,
    description: "Lists the tracks queued in the guild's player in play order. Indices are zero-based for jump_to.",
    properties: GUILD_ONLY,
    required: ["guild_id"],
    request: (args) => ({ method: "GET", path: guildPath(args, "/queue") }),
  }),
  defineTool({
    name: "get_history",
    title: "Playback history",
    annotations: READ,
    description: "Lists recently played tracks for the guild, newest first.",
    properties: GUILD_ONLY,
    required: ["guild_id"],
    request: (args) => ({ method: "GET", path: guildPath(args, "/history") }),
  }),
  defineTool({
    name: "play",
    title: "Play music",
    annotations: ADDS_FROM_OUTSIDE,
    description:
      "Searches for a query or URL and queues the result in the guild. Pass channel_id from list_channels when the bot is not in voice: it joins that channel. If the bot is already in another voice channel, channel_id is refused and the player is never moved. Set next to true to play it next.",
    properties: PLAY_PROPERTIES,
    required: ["guild_id", "query"],
    request: (args) => ({ method: "POST", path: guildPath(args, "/play"), body: playBody(args) }),
  }),
  defineTool({
    name: "pause",
    title: "Pause",
    annotations: SETTING,
    description: "Pauses the current track in the guild.",
    properties: GUILD_ONLY,
    required: ["guild_id"],
    request: (args) => ({ method: "POST", path: guildPath(args, "/pause") }),
  }),
  defineTool({
    name: "resume",
    title: "Resume",
    annotations: SETTING,
    description: "Resumes playback in the guild.",
    properties: GUILD_ONLY,
    required: ["guild_id"],
    request: (args) => ({ method: "POST", path: guildPath(args, "/resume") }),
  }),
  defineTool({
    name: "skip",
    title: "Skip track",
    annotations: DESTRUCTIVE_EACH_TIME,
    description: "Skips the current track in the guild.",
    properties: GUILD_ONLY,
    required: ["guild_id"],
    request: (args) => ({ method: "POST", path: guildPath(args, "/skip") }),
  }),
  defineTool({
    name: "back",
    title: "Previous track",
    annotations: DESTRUCTIVE_EACH_TIME,
    description: "Plays the previous track in the guild.",
    properties: GUILD_ONLY,
    required: ["guild_id"],
    request: (args) => ({ method: "POST", path: guildPath(args, "/back") }),
  }),
  defineTool({
    name: "stop",
    title: "Stop playback",
    annotations: DESTRUCTIVE,
    description:
      "Stops playback, clears the queue and leaves the voice channel, unless the guild is always-on. This is destructive.",
    properties: GUILD_ONLY,
    required: ["guild_id"],
    request: (args) => ({ method: "POST", path: guildPath(args, "/stop") }),
  }),
  defineTool({
    name: "shuffle",
    title: "Shuffle the queue",
    annotations: DESTRUCTIVE_EACH_TIME,
    description: "Shuffles the queued tracks in the guild.",
    properties: GUILD_ONLY,
    required: ["guild_id"],
    request: (args) => ({ method: "POST", path: guildPath(args, "/shuffle") }),
  }),
  defineTool({
    name: "set_loop",
    title: "Set loop mode",
    annotations: SETTING,
    description: "Sets the loop mode for the guild: off, track or queue.",
    properties: LOOP_PROPERTIES,
    required: ["guild_id", "mode"],
    request: (args) => ({ method: "POST", path: guildPath(args, "/loop"), body: { mode: args.mode } }),
  }),
  defineTool({
    name: "set_volume",
    title: "Set volume",
    annotations: SETTING,
    description: "Sets the player volume in the guild from 0 to 100.",
    properties: VOLUME_PROPERTIES,
    required: ["guild_id", "level"],
    request: (args) => ({ method: "POST", path: guildPath(args, "/volume"), body: { level: args.level } }),
  }),
  defineTool({
    name: "clear_queue",
    title: "Clear the queue",
    annotations: DESTRUCTIVE,
    description: "Clears the queued tracks in the guild without stopping the current track.",
    properties: GUILD_ONLY,
    required: ["guild_id"],
    request: (args) => ({ method: "POST", path: guildPath(args, "/clear") }),
  }),
  defineTool({
    name: "set_autoplay",
    title: "Turn autoplay on or off",
    annotations: SETTING,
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
    title: "Jump to a queued track",
    annotations: DESTRUCTIVE_EACH_TIME,
    description: "Jumps to a queued track by its zero-based index from get_queue and plays it.",
    properties: JUMP_PROPERTIES,
    required: ["guild_id", "index"],
    request: (args) => ({ method: "POST", path: guildPath(args, "/jump"), body: { index: args.index } }),
  }),
  defineTool({
    name: "seek",
    title: "Move to a point of the track",
    annotations: SETTING,
    description:
      "Moves the current track to an exact position. get_player gives the current position and the track's length; a position past the end counts as the end. Live streams are refused.",
    properties: SEEK_PROPERTIES,
    required: ["guild_id", "position_ms"],
    request: (args) => ({ method: "POST", path: guildPath(args, "/seek"), body: { positionMs: args.position_ms, trackUri: args.track_uri } }),
  }),
  defineTool({
    name: "start_radio",
    title: "Start a radio",
    annotations: ADDS_FROM_OUTSIDE,
    description:
      "Queues songs like the current one, from its YouTube mix, behind what is already queued, and turns autoplay on. To start from another song, play it first.",
    properties: GUILD_ONLY,
    required: ["guild_id"],
    request: (args) => ({ method: "POST", path: guildPath(args, "/radio") }),
  }),
];

export function mcpTools(): ToolDef[] {
  return TOOL_SPECS.map(({ name, title, description, annotations, inputSchema }) => ({ name, title, description, annotations, inputSchema }));
}

// The revisions that open with an initialize handshake.
const LATEST_HANDSHAKE_VERSION = "2025-11-25";
const HANDSHAKE_VERSIONS: readonly unknown[] = [LATEST_HANDSHAKE_VERSION, "2025-06-18", "2025-03-26", "2024-11-05"];
const PROTOCOL_VERSIONS: readonly unknown[] = [MODERN_VERSION, ...HANDSHAKE_VERSIONS];
const CAPABILITIES = { tools: { listChanged: false } };
const INSTRUCTIONS =
  "This server controls a Discord music bot. Call list_guilds to find guild_id values, then list_channels or get_player; get_live shows what every guild plays. Pass channel_id from list_channels to play when the bot is not in voice. stop clears the queue and leaves voice.";

const METHOD_NOT_FOUND = -32601;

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

function isJsonRpcId(value: unknown): value is JsonRpcId {
  return value === null || typeof value === "string" || typeof value === "number";
}

function errorResponse(id: JsonRpcId, error: RpcError, status: number): Response {
  return Response.json({ jsonrpc: "2.0", id, error }, { status });
}

type ParseOutcome = { ok: true; message: ParsedMessage } | { ok: false; response: Response };

function reject(id: JsonRpcId, message: string): ParseOutcome {
  return { ok: false, response: errorResponse(id, { code: -32600, message }, 400) };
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
    return { ok: false, response: errorResponse(null, { code: -32700, message: "Parse error" }, 400) };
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

function argumentsProblem({ inputSchema }: ToolSpec, args: Record<string, unknown>): string | undefined {
  const missing = inputSchema.required.find((name) => !Object.hasOwn(args, name));
  if (missing) return `${missing} is required`;
  for (const [name, value] of Object.entries(args)) {
    const problem = valueProblem(inputSchema.properties, name, value);
    if (problem) return problem;
  }
  return undefined;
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

// A bad argument is a tool error, not a protocol error: the model sees it and can correct itself.
async function callTool(tool: ToolSpec, args: Record<string, unknown>, api: McpApi): Promise<ToolResult> {
  const problem = argumentsProblem(tool, args);
  if (problem) return toolError("INVALID_ARGUMENTS", problem);
  const request = tool.request(args);
  try {
    const result = await api.call(request.method, request.path, request.body);
    return isApiError(result) ? toolError(result.code, result.message) : toolSuccess(result);
  } catch (error) {
    return thrownToolError(error);
  }
}

function initializeResult(params: unknown, botName: string): object {
  const requested = isRecord(params) ? params.protocolVersion : undefined;
  return {
    protocolVersion: HANDSHAKE_VERSIONS.includes(requested) ? requested : LATEST_HANDSHAKE_VERSION,
    capabilities: CAPABILITIES,
    serverInfo: serverInfo(botName),
    instructions: INSTRUCTIONS,
  };
}

type Outcome = { result: object } | { error: RpcError };

const invalidParams = (message: string): Outcome => ({ error: { code: -32602, message } });

async function callToolRequest(params: unknown, api: McpApi): Promise<Outcome> {
  if (!isRecord(params)) return invalidParams("Invalid params: params must be an object");
  const { name, arguments: args = {} } = params;
  if (typeof name !== "string" || name.length === 0) return invalidParams("Invalid params: name must be a non-empty string");
  const tool = TOOL_SPECS.find((entry) => entry.name === name);
  if (!tool) return invalidParams(`Unknown tool: ${name}`);
  if (!isRecord(args)) return invalidParams("Invalid params: arguments must be an object");
  return { result: await callTool(tool, args, api) };
}

// The methods that only one of the two kinds of revision has.
function lifecycleResult({ method, params }: ParsedMessage, botName: string, modern: boolean): object | undefined {
  if (modern) {
    return method === "server/discover" ? { supportedVersions: PROTOCOL_VERSIONS, capabilities: CAPABILITIES, instructions: INSTRUCTIONS } : undefined;
  }
  if (method === "initialize") return initializeResult(params, botName);
  return method === "ping" ? {} : undefined;
}

async function dispatch(message: ParsedMessage, api: McpApi, modern: boolean): Promise<Outcome> {
  const { method, params } = message;
  if (method === "tools/list") return { result: { tools: mcpTools() } };
  if (method === "tools/call") return callToolRequest(params, api);
  const result = lifecycleResult(message, api.botName, modern);
  return result ? { result } : { error: { code: METHOD_NOT_FOUND, message: `Method not found: ${method}` } };
}

// 2026-07-28 names its version in the headers and the body; the older revisions at most in the header.
function isModern({ params }: ParsedMessage, headers: Headers): boolean {
  return [headers.get("mcp-protocol-version"), bodyVersion(params)].some((version) => version != null && !HANDSHAKE_VERSIONS.includes(version));
}

function requestProblem(message: ParsedMessage, headers: Headers): RpcError | undefined {
  const requested = headers.get("mcp-protocol-version");
  if (requested !== null && !PROTOCOL_VERSIONS.includes(requested)) {
    return { code: -32022, message: "Unsupported protocol version", data: { supported: PROTOCOL_VERSIONS, requested } };
  }
  return message.hasId && isModern(message, headers) ? modernProblem(message, headers) : undefined;
}

async function answer(message: ParsedMessage, headers: Headers, api: McpApi): Promise<Response> {
  const { id, method } = message;
  const problem = requestProblem(message, headers);
  if (problem) return errorResponse(id, problem, 400);
  if (!message.hasId) return new Response(null, { status: 202 });
  const modern = isModern(message, headers);
  const outcome = await dispatch(message, api, modern);
  if ("error" in outcome) return errorResponse(id, outcome.error, modern && outcome.error.code === METHOD_NOT_FOUND ? 404 : 200);
  return Response.json({ jsonrpc: "2.0", id, result: modern ? modernResult(method, outcome.result, api.botName) : outcome.result });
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
  const parsed = await readMessage(request);
  if (!parsed.ok) return parsed.response;
  return answer(parsed.message, request.headers, api);
}
