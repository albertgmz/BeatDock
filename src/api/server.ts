// The web API: authentication, routing and body validation in front of the routes, and the web panel's files.
import { logger } from "../logger.ts";
import { createAuth } from "./auth.ts";
import type { ApiContext } from "./context.ts";
import { API_PREFIX, openApiDocument } from "./openapi.ts";
import { ApiError, type Route, ROUTES } from "./routes.ts";
import { bodyProblem } from "./schema.ts";
import { type PanelFile, panelFiles, panelResponse } from "./webPanel.ts";

export type { ApiContext } from "./context.ts";

const MIN_TOKEN_LENGTH = 32;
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
  handle: () => openApiDocument(ALL_ROUTES),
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

async function readBody(request: Request, route: Route): Promise<Record<string, unknown>> {
  if (!route.body) return {};
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    throw new ApiError(400, "INVALID_BODY", "The body must be a JSON object");
  }
  const problem = bodyProblem(route.body, body);
  if (problem) throw new ApiError(400, "INVALID_BODY", problem);
  return body as Record<string, unknown>;
}

async function dispatch(ctx: ApiContext, request: Request): Promise<Response> {
  const { route, guildId } = findRoute(request.method, new URL(request.url).pathname);
  if (route.path.includes("{id}") && !ctx.client.guilds.cache.has(guildId)) {
    throw new ApiError(404, "UNKNOWN_GUILD", "The bot is not in that guild");
  }
  const body = await readBody(request, route);
  return Response.json(await route.handle(ctx, { guildId, body }));
}

function errorResponse(error: unknown): Response {
  if (!(error instanceof ApiError)) logger.error("API request failed:", error);
  const known = error instanceof ApiError ? error : new ApiError(500, "INTERNAL", "Internal error");
  return Response.json({ error: { code: known.code, message: known.message } }, { status: known.status, headers: known.headers });
}

function authError(retryAfterSeconds: number | undefined): ApiError {
  if (retryAfterSeconds === undefined) return new ApiError(401, "UNAUTHORIZED", "A valid bearer token is required", { "www-authenticate": "Bearer" });
  return new ApiError(429, "LOCKED_OUT", "Too many failed attempts", { "retry-after": String(retryAfterSeconds) });
}

// The panel's files hold no data and no token, so they skip the bearer check. So does every other path outside the API, with a
// 404: browsers ask for /favicon.ico on their own, and those requests must not count toward a lockout.
function publicResponse(request: Request, panel: ReadonlyMap<string, PanelFile>): Response | undefined {
  const { pathname } = new URL(request.url);
  if (pathname.startsWith(`${API_PREFIX}/`)) return undefined;
  const file = request.method === "GET" ? panel.get(pathname) : undefined;
  return file ? panelResponse(file) : errorResponse(new ApiError(404, "NOT_FOUND", "No such endpoint"));
}

// null when the API cannot run; the bot goes on without it.
export function startApi(ctx: ApiContext, { token, host, port }: ApiOptions, now: () => number = Date.now): ApiServer | null {
  if (token.length < MIN_TOKEN_LENGTH) {
    logger.warn(`Web API disabled: API_TOKEN must be at least ${MIN_TOKEN_LENGTH} characters`);
    return null;
  }
  const authenticate = createAuth(token, now);
  const panel = panelFiles(ctx.config.defaultLanguage);
  try {
    const server = Bun.serve({
      hostname: host,
      port,
      maxRequestBodySize: MAX_BODY_BYTES,
      idleTimeout: IDLE_TIMEOUT_SECONDS,
      async fetch(request, self) {
        const open = publicResponse(request, panel);
        if (open) return open;
        const auth = authenticate(self.requestIP(request)?.address ?? "unknown", request.headers.get("authorization"));
        if (!auth.ok) return errorResponse(authError(auth.retryAfterSeconds));
        return dispatch(ctx, request).catch(errorResponse);
      },
    });
    logger.info(`Web API and panel listening on ${host}:${server.port}`);
    return { port: server.port ?? port, stop: () => server.stop(true) };
  } catch (error) {
    logger.warn(`Web API disabled: could not listen on ${host}:${port}: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}
