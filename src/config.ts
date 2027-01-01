import { DefaultSources, type SearchPlatform } from "lavalink-client";
import { isLocale, type Locale } from "./i18n.ts";
import { isLogLevel, type LogLevel } from "./logger.ts";

export type LavalinkConfig =
  | { mode: "local"; host: string; port: number; password: string }
  | { mode: "public" };

// Only in local mode: the bot mints YouTube poTokens from bgutil and pushes them to its own Lavalink.
export interface PotRefreshConfig {
  bgutilUrl: string;
  intervalMs: number;
}

// Only with API_TOKEN set. The server itself refuses a token that is too short.
export interface ApiConfig {
  token: string;
  host: string;
  port: number;
}

export interface Config {
  api?: ApiConfig;
  token: string;
  allowedRoles: readonly string[];
  autoplayDefault: boolean;
  autoplayTargetCount: number;
  defaultLanguage: Locale;
  defaultSearchPlatform: SearchPlatform;
  defaultVolume: number;
  // Set: commands register to this guild only (instant, for development). Unset: globally.
  devGuildId?: string;
  emptyChannelDestroyMs: number;
  queueEmptyDestroyMs: number;
  healthcheckHeartbeatPath: string;
  // SQLite file for playback history; its directory is created on startup.
  databasePath: string;
  lavalink: LavalinkConfig;
  logLevel: LogLevel;
  potRefresh?: PotRefreshConfig;
  publicNodeHostAllowlist: readonly string[];
  // Removes the links to the BeatDock repository from /about and the welcome message.
  hideProjectLinks: boolean;
  sponsorBlock: boolean;
  // Shows the current track as the voice channel's status.
  voiceChannelStatus: boolean;
  // With 3 or more listeners, skip and stop need half of them to agree.
  voteSkip: boolean;
}

export class ConfigError extends Error {
  override name = "ConfigError";
}

type Env = Record<string, string | undefined>;

interface Choice<T extends string> {
  isValid: (value: string) => value is T;
  hint: string;
  normalize?: (value: string) => string;
}

// Collects every problem so the operator sees them all in one run.
class Reader {
  readonly errors: string[] = [];

  constructor(private readonly env: Env) {}

  // Blank counts as unset, like the `||` defaults in 2.x.
  raw(name: string): string | undefined {
    const value = this.env[name]?.trim();
    return value ? value : undefined;
  }

  fail(name: string, problem: string, value?: string): void {
    this.errors.push(value === undefined ? `${name}: ${problem}` : `${name}: ${problem} (got "${value}")`);
  }

  string(name: string, fallback: string): string {
    return this.raw(name) ?? fallback;
  }

  list(name: string, normalize: (entry: string) => string = (entry) => entry.trim()): string[] {
    return (this.raw(name) ?? "").split(",").map(normalize).filter(Boolean);
  }

  integer(name: string, fallback: number, min: number, max = Number.MAX_SAFE_INTEGER): number {
    const value = this.raw(name);
    if (value === undefined) return fallback;
    const parsed = /^-?\d+$/.test(value) ? Number(value) : Number.NaN;
    if (parsed >= min && parsed <= max) return parsed;
    const range = max === Number.MAX_SAFE_INTEGER ? `>= ${min}` : `between ${min} and ${max}`;
    this.fail(name, `must be an integer ${range}`, value);
    return fallback;
  }

  choice<T extends string>(name: string, fallback: T, rule: Choice<T>): T {
    const { isValid, hint, normalize = (value: string) => value } = rule;
    const value = this.raw(name);
    if (value === undefined) return fallback;
    const normalized = normalize(value);
    if (isValid(normalized)) return normalized;
    this.fail(name, `must be ${hint}`, value);
    return fallback;
  }

  flag(name: string): boolean {
    return this.choice(name, "false", { isValid: isBoolean, hint: '"true" or "false"' }) === "true";
  }
}

const BOOLEANS = ["true", "false"] as const;
const isBoolean = (value: string): value is (typeof BOOLEANS)[number] => (BOOLEANS as readonly string[]).includes(value);
const toLower = (value: string): string => value.toLowerCase();
const isSearchPlatform = (value: string): value is SearchPlatform => Object.hasOwn(DefaultSources, value);

// Same normalization the 2.x network guard applied to allowlist entries.
function normalizeHost(host: string): string {
  return host.trim().replace(/^\[(.*)\]$/, "$1").replace(/\.$/, "").toLowerCase();
}

function readLavalink(reader: Reader): LavalinkConfig {
  const host = reader.raw("LAVALINK_HOST");
  const port = reader.raw("LAVALINK_PORT");
  const password = reader.raw("LAVALINK_PASSWORD");
  if (!host || !port || !password) return { mode: "public" };
  return { mode: "local", host, port: reader.integer("LAVALINK_PORT", 0, 1, 65535), password };
}

function readHttpUrl(reader: Reader, name: string, fallback: string): string {
  const value = reader.raw(name);
  if (value === undefined) return fallback;
  const protocol = URL.parse(value)?.protocol;
  if (protocol === "http:" || protocol === "https:") return value.replace(/\/+$/, "");
  reader.fail(name, "must be an http(s) URL", value);
  return fallback;
}

function readPotRefresh(reader: Reader, lavalink: LavalinkConfig): PotRefreshConfig | undefined {
  if (lavalink.mode !== "local") return undefined;
  return {
    bgutilUrl: readHttpUrl(reader, "BGUTIL_URL", "http://bgutil-provider:4416"),
    intervalMs: reader.integer("POT_REFRESH_INTERVAL", 1800, 60) * 1000,
  };
}

function readApi(reader: Reader): ApiConfig | undefined {
  const token = reader.raw("API_TOKEN");
  if (token === undefined) return undefined;
  return { token, host: reader.string("API_HOST", "127.0.0.1"), port: reader.integer("API_PORT", 38417, 1, 65535) };
}

function readGuildId(reader: Reader): string | undefined {
  const value = reader.raw("DEV_GUILD_ID");
  if (value === undefined || /^\d{1,20}$/.test(value)) return value;
  reader.fail("DEV_GUILD_ID", "must be a Discord guild id (digits only)", value);
  return undefined;
}

function readToken(reader: Reader): string {
  const token = reader.raw("TOKEN");
  if (token === undefined) reader.fail("TOKEN", "is required");
  return token ?? "";
}

export function loadConfig(env: Env): Config {
  const reader = new Reader(env);
  const lavalink = readLavalink(reader);
  const config: Config = {
    api: readApi(reader),
    token: readToken(reader),
    allowedRoles: reader.list("ALLOWED_ROLES"),
    autoplayDefault: reader.flag("AUTOPLAY_DEFAULT"),
    autoplayTargetCount: reader.integer("AUTOPLAY_TARGET_COUNT", 25, 1),
    defaultLanguage: reader.choice("DEFAULT_LANGUAGE", "en", { isValid: isLocale, hint: "one of en, es, tr, it, pt-BR" }),
    defaultSearchPlatform: reader.choice("DEFAULT_SEARCH_PLATFORM", "ytmsearch", {
      isValid: isSearchPlatform,
      hint: "a lavalink-client search platform such as ytmsearch, ytsearch or scsearch",
      normalize: toLower,
    }),
    defaultVolume: reader.integer("DEFAULT_VOLUME", 80, 0, 100),
    devGuildId: readGuildId(reader),
    emptyChannelDestroyMs: reader.integer("EMPTY_CHANNEL_DESTROY_MS", 60000, 0),
    queueEmptyDestroyMs: reader.integer("QUEUE_EMPTY_DESTROY_MS", 30000, 0),
    healthcheckHeartbeatPath: reader.string("HEALTHCHECK_HEARTBEAT_PATH", "/tmp/beatdock-alive"),
    databasePath: reader.string("DATABASE_PATH", "data/beatdock.sqlite"),
    lavalink,
    logLevel: reader.choice("LOG_LEVEL", "info", { isValid: isLogLevel, hint: "one of debug, info, warn, error", normalize: toLower }),
    potRefresh: readPotRefresh(reader, lavalink),
    publicNodeHostAllowlist: reader.list("PUBLIC_NODE_HOST_ALLOWLIST", normalizeHost),
    hideProjectLinks: reader.flag("HIDE_PROJECT_LINKS"),
    sponsorBlock: reader.flag("SPONSORBLOCK_ENABLED"),
    voiceChannelStatus: reader.flag("VOICE_CHANNEL_STATUS"),
    voteSkip: reader.flag("VOTE_SKIP"),
  };
  if (reader.errors.length > 0) {
    throw new ConfigError(`Invalid configuration:\n- ${reader.errors.join("\n- ")}`);
  }
  return config;
}
