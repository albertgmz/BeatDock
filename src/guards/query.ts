import type { MessageKey } from "../i18n.ts";
import { isSafeExternalHost } from "./network.ts";

export type QueryCheck = { ok: true; query: string } | { ok: false; reason: MessageKey };

const SEARCH_PREFIXES = ["ytsearch:", "ytmsearch:", "scsearch:", "spsearch:", "amsearch:", "dzsearch:", "ymsearch:"];
const BLOCKED_PROTOCOLS = new Set(["data:", "file:", "ftp:", "gopher:", "javascript:"]);
const MAX_SEARCH_LENGTH = 200;
// Leaves room inside Discord's 3 s interaction ACK window; a timeout fails closed.
const QUERY_VALIDATION_TIMEOUT_MS = 2500;

const BARE_LINK = /^(www\.|[a-z0-9-]+(\.[a-z0-9-]+)+)(:\d+)?\//i;
const BARE_LOCAL_ADDRESS = /^(localhost|(\d{1,3}\.){3}\d{1,3}|\[[0-9a-f:]+\])(:\d+)?(\/|$)/i;

const NOT_ALLOWED: QueryCheck = { ok: false, reason: "QUERY_NOT_ALLOWED" };

function hasSearchPrefix(value: string): boolean {
  const lower = value.toLowerCase();
  return SEARCH_PREFIXES.some((prefix) => lower.startsWith(prefix));
}

// Lowercased like lavalink-client does, which turns signs such as the Kelvin sign into plain letters.
function stripToken(token: string): string {
  return token.toLowerCase().replace(/^[<("'`]+|[>)"',`]+$/g, "");
}

// Throws on a token that looks like a URL but does not parse.
function parseUrlToken(token: string): URL | null {
  const cleaned = stripToken(token);
  if (!cleaned || hasSearchPrefix(cleaned)) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(cleaned)) return new URL(cleaned);
  if (BARE_LOCAL_ADDRESS.test(cleaned) || BARE_LINK.test(cleaned)) return new URL(`https://${cleaned}`);
  return null;
}

// lavalink-client drops prefixes such as "link:" or "ytsearch:" and loads the address left behind.
const PREFIXED = /^[a-z][a-z0-9+.-]*:(?!\/\/)(.+)$/i;
// lavaplayer fetches icy:// as http://.
const WEB_PROTOCOLS = new Set(["http:", "https:", "icy:"]);

async function isTokenAllowed(token: string): Promise<boolean> {
  const behindPrefix = PREFIXED.exec(stripToken(token))?.[1];
  if (behindPrefix && !(await isTokenAllowed(behindPrefix))) return false;
  const url = parseUrlToken(token);
  if (!url) return true;
  if (BLOCKED_PROTOCOLS.has(url.protocol)) return false;
  if (!WEB_PROTOCOLS.has(url.protocol)) return true;
  return isSafeExternalHost(url.hostname);
}

async function isQueryAllowed(query: string): Promise<boolean> {
  for (const token of query.match(/\S+/g) ?? []) {
    if (!(await isTokenAllowed(token))) return false;
  }
  return true;
}

async function isQueryAllowedInTime(query: string): Promise<boolean> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      isQueryAllowed(query).catch(() => false),
      new Promise<boolean>((resolve) => {
        timeout = setTimeout(() => resolve(false), QUERY_VALIDATION_TIMEOUT_MS);
      }),
    ]);
  } finally {
    clearTimeout(timeout);
  }
}

// A pasted link without https:// would otherwise reach Lavalink as a text search and find nothing.
export function normalizePlaybackQuery(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || /\s/.test(trimmed) || hasSearchPrefix(trimmed)) return trimmed;
  return BARE_LINK.test(trimmed) ? `https://${trimmed}` : trimmed;
}

export async function checkPlaybackQuery(raw: string): Promise<QueryCheck> {
  const query = normalizePlaybackQuery(raw);
  if (!query) return { ok: false, reason: "SEARCH_EMPTY_QUERY" };
  return (await isQueryAllowedInTime(query)) ? { ok: true, query } : NOT_ALLOWED;
}

export async function checkSearchQuery(raw: string): Promise<QueryCheck> {
  if (!raw.trim()) return { ok: false, reason: "SEARCH_EMPTY_QUERY" };
  if (raw.length > MAX_SEARCH_LENGTH) return { ok: false, reason: "SEARCH_QUERY_TOO_LONG" };
  return checkPlaybackQuery(raw);
}
