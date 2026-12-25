// The answers of the API that only this page reads, checked before use.
import { type GuildView, isRecord, numberOf, parseTrack, type TrackView } from "./shared.js";

export interface ChannelView {
  id: string;
  name: string;
  listeners: number;
  full: boolean;
  joinable: boolean;
}

export interface HistoryEntry {
  title: string;
  author: string;
  uri: string | null;
  source: string | null;
  durationMs: number;
  autoplay: boolean;
  playedAt: number;
}

export interface LavalinkStats {
  players: number;
  playingPlayers: number;
  uptimeMs: number;
  memoryUsedBytes: number;
  memoryAllocatedBytes: number;
  lavalinkLoad: number;
  systemLoad: number;
}

export interface PluginMismatch {
  name: string;
  expected: string;
  actual: string | null;
}

export interface LavalinkView {
  mode: "local" | "public";
  address: string | null;
  connected: boolean;
  version: string | null;
  stats: LavalinkStats | "pending" | null;
  plugins: PluginMismatch[] | null;
}

export interface PotStatus {
  lastSuccessAt: number | null;
  lastError: { at: number; message: string } | null;
}

export interface StatusView {
  uptimeMs: number;
  bunVersion: string;
  rssBytes: number;
  heapUsedBytes: number;
  pingMs: number;
  guilds: number;
  activePlayers: number;
  loopLagMs: number;
  lavalink: LavalinkView;
  poToken: PotStatus | undefined;
}

export function parseGuilds(data: unknown): GuildView[] | null {
  if (!isRecord(data) || !Array.isArray(data.guilds)) return null;
  const guilds: GuildView[] = [];
  for (const item of data.guilds) {
    if (!isRecord(item) || typeof item.id !== "string" || typeof item.name !== "string") return null;
    guilds.push({
      id: item.id,
      name: item.name,
      playing: item.playing === true,
      iconUrl: typeof item.iconUrl === "string" ? item.iconUrl : null,
      voiceChannelId: typeof item.voiceChannelId === "string" ? item.voiceChannelId : null,
    });
  }
  return guilds;
}

export function parseChannel(value: unknown): ChannelView | null {
  if (!isRecord(value) || typeof value.id !== "string" || typeof value.name !== "string") return null;
  return {
    id: value.id,
    name: value.name,
    listeners: Math.max(0, Math.floor(numberOf(value.listeners))),
    full: value.full === true,
    joinable: value.joinable === true,
  };
}

export function parseChannels(data: unknown): ChannelView[] | null {
  if (!isRecord(data) || !Array.isArray(data.channels)) return null;
  const channels: ChannelView[] = [];
  for (const item of data.channels) {
    const channel = parseChannel(item);
    if (channel) channels.push(channel);
  }
  return channels;
}

export function parseQueue(data: unknown): TrackView[] | null {
  if (!isRecord(data) || !Array.isArray(data.tracks)) return null;
  const tracks: TrackView[] = [];
  for (const item of data.tracks) {
    const track = parseTrack(item);
    if (track) tracks.push(track);
  }
  return tracks;
}

export function parseHistory(data: unknown): HistoryEntry[] | null {
  if (!isRecord(data) || !Array.isArray(data.tracks)) return null;
  const entries: HistoryEntry[] = [];
  for (const item of data.tracks) {
    if (!isRecord(item) || typeof item.title !== "string") continue;
    entries.push({
      title: item.title,
      author: typeof item.author === "string" ? item.author : "",
      uri: typeof item.uri === "string" ? item.uri : null,
      source: typeof item.source === "string" ? item.source : null,
      durationMs: Math.max(0, numberOf(item.durationMs)),
      autoplay: item.autoplay === true,
      playedAt: numberOf(item.playedAt),
    });
  }
  return entries;
}

function parseStats(value: unknown): LavalinkStats | "pending" | null {
  if (value === "pending") return "pending";
  if (!isRecord(value)) return null;
  return {
    players: numberOf(value.players),
    playingPlayers: numberOf(value.playingPlayers),
    uptimeMs: numberOf(value.uptimeMs),
    memoryUsedBytes: numberOf(value.memoryUsedBytes),
    memoryAllocatedBytes: numberOf(value.memoryAllocatedBytes),
    lavalinkLoad: numberOf(value.lavalinkLoad),
    systemLoad: numberOf(value.systemLoad),
  };
}

function parsePlugin(value: unknown): PluginMismatch | null {
  if (!isRecord(value) || typeof value.name !== "string" || typeof value.expected !== "string") return null;
  return {
    name: value.name,
    expected: value.expected,
    actual: typeof value.actual === "string" ? value.actual : null,
  };
}

function parsePlugins(value: unknown): PluginMismatch[] | null {
  if (value === null) return null;
  if (!Array.isArray(value)) return [];
  const plugins: PluginMismatch[] = [];
  for (const item of value) {
    const plugin = parsePlugin(item);
    if (plugin) plugins.push(plugin);
  }
  return plugins;
}

function parseLavalink(value: unknown): LavalinkView | null {
  if (!isRecord(value)) return null;
  return {
    mode: value.mode === "public" ? "public" : "local",
    address: typeof value.address === "string" ? value.address : null,
    connected: value.connected === true,
    version: typeof value.version === "string" ? value.version : null,
    stats: parseStats(value.stats),
    plugins: parsePlugins(value.plugins),
  };
}

function parsePot(value: unknown): PotStatus | undefined {
  if (!isRecord(value)) return undefined;
  const error = isRecord(value.lastError) && typeof value.lastError.at === "number" && typeof value.lastError.message === "string"
    ? { at: value.lastError.at, message: value.lastError.message }
    : null;
  return {
    lastSuccessAt: typeof value.lastSuccessAt === "number" ? value.lastSuccessAt : null,
    lastError: error,
  };
}

export function parseStatus(data: unknown): StatusView | null {
  if (!isRecord(data) || typeof data.uptimeMs !== "number" || typeof data.pingMs !== "number") return null;
  const lavalink = parseLavalink(data.lavalink);
  if (!lavalink) return null;
  return {
    uptimeMs: data.uptimeMs,
    bunVersion: typeof data.bunVersion === "string" ? data.bunVersion : "?",
    rssBytes: numberOf(data.rssBytes),
    heapUsedBytes: numberOf(data.heapUsedBytes),
    pingMs: data.pingMs,
    guilds: numberOf(data.guilds),
    activePlayers: numberOf(data.activePlayers),
    loopLagMs: numberOf(data.loopLagMs),
    lavalink,
    poToken: parsePot(data.poToken),
  };
}
