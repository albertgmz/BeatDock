// The HTTP server: the public panel files, and the web API and MCP endpoint behind the bearer token.
import { logger } from "../logger.ts";
import { handleMcp, type McpApi } from "../mcp/handler.ts";
import { createAuth } from "./auth.ts";
import { type ApiContext, botName } from "./context.ts";
import { API_PREFIX, openApiDocument } from "./openapi.ts";
import { ApiError, type Route, ROUTES } from "./routes.ts";
import { bodyProblem } from "./schema.ts";
import { panelFiles, panelResponse } from "./webPanel.ts";

export type { ApiContext } from "./context.ts";

const MIN_TOKEN_LENGTH = 32;
const MCP_PATH = "/mcp";
const MAX_BODY_BYTES = 16 * 1024;
// Bun's 10 s default would drop a slow /play that still queues, inviting a retry that queues twice.
const IDLE_TIMEOUT_SECONDS = 60;

export interface ApiOptions {
  token: string;
  host: string;
  port: number;
}

export interface ApiServer {
  port: number;
  stop(): Promise<void>;
}

const DOCUMENT: Route = {
  method: "GET",
  path: "/openapi.json",
  summary: "This document",
  handle: (ctx) => openApiDocument(ALL_ROUTES, botName(ctx)),
};
const ALL_ROUTES: readonly Route[] = [...ROUTES, DOCUMENT];

// The guild id of a matching path ("" when the path has none), or undefined when it does not match.
function matchPath(pattern: string, path: string): string | undefined {
  const expected = `${API_PREFIX}${pattern}`.split("/");
  const actual = path.split("/");
  if (expected.length !== actual.length) return undefined;
  let guildId = "";
  for (const [index, segment] of expected.entries()) {
    const value = actual[index] ?? "";
    if (segment === "{id}") guildId = value;
    else if (segment !== value) return undefined;
  }
  return guildId;
}

function findRoute(method: string, path: string): { route: Route; guildId: string } {
  let known = false;
  for (const route of ALL_ROUTES) {
    const guildId = matchPath(route.path, path);
    if (guildId === undefined) continue;
    if (route.method === method) return { route, guildId };
    known = true;
  }
  if (known) throw new ApiError(405, "METHOD_NOT_ALLOWED", "Method not allowed");
  throw new ApiError(404, "NOT_FOUND", "No such endpoint");
}

async function readJson(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new ApiError(400, "INVALID_BODY", "The body must be a JSON object");
  }
}

function checkedBody(route: Route, body: unknown): Record<string, unknown> {
  if (!route.body) return {};
  const problem = bodyProblem(route.body, body);
  if (problem) throw new ApiError(400, "INVALID_BODY", problem);
  return body as Record<string, unknown>;
}

interface RouteCall {
  method: string;
  path: string;
  // Read only when the route takes a body.
  readBody: () => unknown;
}

// The one way into the routes, for HTTP and MCP alike.
async function callRoute(ctx: ApiContext, { method, path, readBody }: RouteCall): Promise<unknown> {
  const { route, guildId } = findRoute(method, path);
  if (route.path.includes("{id}") && !ctx.client.guilds.cache.has(guildId)) {
    throw new ApiError(404, "UNKNOWN_GUILD", "The bot is not in that guild");
  }
  const body = checkedBody(route, route.body ? await readBody() : undefined);
  return route.handle(ctx, { guildId, body });
}

// Logs an unexpected error and hides its details from the client.
function toApiError(error: unknown): ApiError {
  if (error instanceof ApiError) return error;
  logger.error("API request failed:", error);
  return new ApiError(500, "INTERNAL", "Internal error");
}

function errorResponse(error: unknown): Response {
  const known = toApiError(error);
  return Response.json({ error: { code: known.code, message: known.message } }, { status: known.status, headers: known.headers });
}

function authError(retryAfterSeconds: number | undefined): ApiError {
  if (retryAfterSeconds === undefined) return new ApiError(401, "UNAUTHORIZED", "A valid bearer token is required", { "www-authenticate": "Bearer" });
  return new ApiError(429, "LOCKED_OUT", "Too many failed attempts", { "retry-after": String(retryAfterSeconds) });
}

function createMcpApi(ctx: ApiContext): McpApi {
  return {
    get botName() {
      return botName(ctx);
    },
    call: (method, path, body = {}) =>
      callRoute(ctx, { method, path: `${API_PREFIX}${path}`, readBody: () => body }).catch((error: unknown) => {
        throw toApiError(error);
      }),
  };
}

function createHandler(ctx: ApiContext, authenticate: ReturnType<typeof createAuth>): (request: Request, address: string) => Promise<Response> {
  const panel = panelFiles(ctx.config.defaultLanguage, () => botName(ctx));
  const mcpApi = createMcpApi(ctx);

  return async (request, address) => {
    const { method } = request;
    const path = new URL(request.url).pathname;
    if (path !== MCP_PATH && path !== API_PREFIX && !path.startsWith(`${API_PREFIX}/`)) {
      // Public, and never counted as a failed login: browsers ask for paths such as /favicon.ico on their own.
      const file = method === "GET" ? panel.get(path) : undefined;
      if (!file) throw new ApiError(404, "NOT_FOUND", "No such endpoint");
      return panelResponse(file);
    }
    const auth = authenticate(address, request.headers.get("authorization"));
    if (!auth.ok) throw authError(auth.retryAfterSeconds);
    if (path === MCP_PATH) return handleMcp(request, mcpApi);
    return Response.json(await callRoute(ctx, { method, path, readBody: () => readJson(request) }));
  };
}

// null when the API cannot run; the bot goes on without it.
export function startApi(ctx: ApiContext, { token, host, port }: ApiOptions, now: () => number = Date.now): ApiServer | null {
  if (token.length < MIN_TOKEN_LENGTH) {
    logger.warn(`Web API disabled: API_TOKEN must be at least ${MIN_TOKEN_LENGTH} characters`);
    return null;
  }
  const handle = createHandler(ctx, createAuth(token, now));
  try {
    const server = Bun.serve({
      hostname: host,
      port,
      maxRequestBodySize: MAX_BODY_BYTES,
      idleTimeout: IDLE_TIMEOUT_SECONDS,
      fetch: (request, self) => handle(request, self.requestIP(request)?.address ?? "unknown").catch(errorResponse),
    });
    logger.info(`Web API, panel and MCP listening on ${host}:${server.port}`);
    return { port: server.port ?? port, stop: () => server.stop(true) };
  } catch (error) {
    logger.warn(`Web API disabled: could not listen on ${host}:${port}: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}
