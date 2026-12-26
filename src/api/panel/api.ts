// Requests to the bot, and what their errors mean.
import { isRecord } from "./shared.js";

export interface FetchResult {
  ok: boolean;
  status: number;
  data?: unknown;
  code?: string;
  message?: string;
  retryAfter?: number;
}

export interface RequestOptions {
  method?: "GET" | "POST";
  body?: Record<string, unknown>;
  signal?: AbortSignal;
}

const ERROR_KEYS: Record<string, string> = {
  UNAUTHORIZED: "PANEL_ERROR_UNAUTHORIZED",
  LOCKED_OUT: "PANEL_ERROR_LOCKED_OUT",
  UNREACHABLE: "PANEL_ERROR_UNREACHABLE",
  NO_PLAYER: "PANEL_ERROR_NO_PLAYER",
  OTHER_VOICE_CHANNEL: "PANEL_ERROR_OTHER_VOICE_CHANNEL",
  CHANNEL_NOT_JOINABLE: "PANEL_ERROR_CHANNEL_NOT_JOINABLE",
  UNKNOWN_CHANNEL: "PANEL_ERROR_UNKNOWN_CHANNEL",
  PLAYER_GONE: "PANEL_ERROR_PLAYER_GONE",
  LAVALINK_ERROR: "PANEL_ERROR_LAVALINK_ERROR",
  LAVALINK_TIMEOUT: "PANEL_ERROR_LAVALINK_TIMEOUT",
  LAVALINK_UNAVAILABLE: "PANEL_ERROR_LAVALINK_UNAVAILABLE",
  NO_RESULTS: "PANEL_ERROR_NO_RESULTS",
  QUERY_NOT_ALLOWED: "PANEL_ERROR_QUERY_NOT_ALLOWED",
  NOTHING_PLAYING: "PANEL_ERROR_NOTHING_PLAYING",
  QUEUE_EMPTY: "PANEL_ERROR_QUEUE_EMPTY",
  ALREADY_PAUSED: "PANEL_ERROR_ALREADY_PAUSED",
  ALREADY_PLAYING: "PANEL_ERROR_ALREADY_PLAYING",
  AUTOPLAY_BLOCKS_ACTION: "PANEL_ERROR_AUTOPLAY_BLOCKS_ACTION",
  NO_PREVIOUS_SONG: "PANEL_ERROR_NO_PREVIOUS_SONG",
  QUEUE_JUMP_INVALID: "PANEL_ERROR_QUEUE_JUMP_INVALID",
  SEEK_UNAVAILABLE: "PANEL_ERROR_SEEK_UNAVAILABLE",
  SEEK_TRACK_CHANGED: "PANEL_ERROR_SEEK_TRACK_CHANGED",
  UNKNOWN_GUILD: "PANEL_ERROR_UNKNOWN_GUILD",
};

function defaultErrorCode(status: number): string {
  if (status === 401) return "UNAUTHORIZED";
  if (status === 429) return "LOCKED_OUT";
  if (status === 404) return "NOT_FOUND";
  return "INTERNAL";
}

export function errorKeyFor(code: string | undefined): string {
  return code ? ERROR_KEYS[code] ?? "PANEL_ERROR_OTHER" : "PANEL_ERROR_OTHER";
}

async function readResponseBody(response: Response): Promise<unknown> {
  try {
    const body: unknown = await response.json();
    return body;
  } catch {
    return null;
  }
}

function requestHeaders(activeToken: string, hasBody: boolean): Record<string, string> {
  const headers: Record<string, string> = { Authorization: `Bearer ${activeToken}` };
  if (hasBody) headers["Content-Type"] = "application/json";
  return headers;
}

function parseRetryAfter(header: string | null): number | undefined {
  if (header === null) return undefined;
  const parsed = Number(header);
  return Number.isFinite(parsed) ? Math.max(0, Math.ceil(parsed)) : undefined;
}

function errorResult(response: Response, data: unknown): FetchResult {
  const error = isRecord(data) && isRecord(data.error) ? data.error : {};
  return {
    ok: false,
    status: response.status,
    code: typeof error.code === "string" ? error.code : defaultErrorCode(response.status),
    message: typeof error.message === "string" ? error.message : undefined,
    retryAfter: parseRetryAfter(response.headers.get("retry-after")),
  };
}

export async function request(token: string, path: string, options: RequestOptions = {}): Promise<FetchResult> {
  const bodyText = options.body === undefined ? undefined : JSON.stringify(options.body);
  const headers = requestHeaders(token, bodyText !== undefined);
  let response: Response;
  try {
    response = await fetch(path, { method: options.method ?? "GET", headers, body: bodyText, cache: "no-store", signal: options.signal });
  } catch {
    return { ok: false, status: 0, code: "UNREACHABLE" };
  }
  const data = await readResponseBody(response);
  if (response.ok) return { ok: true, status: response.status, data };
  return errorResult(response, data);
}

export function firstFailure(results: readonly FetchResult[]): FetchResult | null {
  for (const result of results) {
    if (!result.ok && result.status !== 404) return result;
  }
  return null;
}

// A 5xx with one of the API's own codes (such as LAVALINK_ERROR) comes from a bot that is answering.
export function isOfflineResult(result: FetchResult): boolean {
  if (result.status === 0) return true;
  return result.status >= 500 && !Object.hasOwn(ERROR_KEYS, result.code ?? "");
}
