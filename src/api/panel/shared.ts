// What the panel's scripts share: the API's player and server views, checked parsing, and small DOM builders.
export type LoopMode = "off" | "track" | "queue";
export const LOOP_LABEL_KEYS: Record<LoopMode, string> = {
  off: "PANEL_LOOP_OFF",
  track: "PANEL_LOOP_TRACK",
  queue: "PANEL_LOOP_QUEUE",
};
// One pass, so a title that holds "{1}" or "$&" stays as it is.
export function fillTemplate(template: string, args: readonly (string | number)[]): string {
  return template.replace(/\{(\d+)\}/g, (slot, index) => String(args[Number(index)] ?? slot));
}

export type Translate = (key: string, ...args: (string | number)[]) => string;

export interface TrackView {
  title: string;
  author: string | null;
  uri: string | null;
  source: string | null;
  durationMs: number;
  isStream: boolean;
  requesterId: string | null;
  artworkUrl: string | null;
}

export interface PlayerView {
  voiceChannelId: string | null;
  playing: boolean;
  paused: boolean;
  volume: number;
  loop: LoopMode;
  autoplay: boolean;
  // The bot is alone in its channel, so the track does not move.
  waiting: boolean;
  positionMs: number;
  track: TrackView | null;
  queueLength: number;
}

export interface GuildView {
  id: string;
  name: string;
  playing: boolean;
  iconUrl: string | null;
  voiceChannelId: string | null;
}

export function element<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const brokenPictures = new Set<string>();

// Lazy, so a card built only to be compared with the one on screen never asks for its images.
// A picture that fails goes away and is not built again: whoever shows it has something behind it.
export function picture(url: string | null, className?: string): HTMLImageElement | null {
  if (url === null || brokenPictures.has(url)) return null;
  const image = element("img", className);
  image.loading = "lazy";
  image.referrerPolicy = "no-referrer";
  image.alt = "";
  image.addEventListener("error", () => {
    brokenPictures.add(url);
    image.remove();
  });
  image.src = url;
  return image;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function numberOf(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

export function clampVolume(value: number): number {
  return Math.max(0, Math.min(100, Math.trunc(value)));
}

export function safeUrl(value: string | null | undefined, httpsOnly: boolean): string | null {
  if (!value || !URL.canParse(value)) return null;
  const url = new URL(value);
  if (url.protocol === "https:") return url.href;
  return !httpsOnly && url.protocol === "http:" ? url.href : null;
}

export function parseTrack(value: unknown): TrackView | null {
  if (!isRecord(value) || typeof value.title !== "string") return null;
  return {
    title: value.title,
    author: typeof value.author === "string" ? value.author : null,
    uri: typeof value.uri === "string" ? value.uri : null,
    source: typeof value.source === "string" ? value.source : null,
    durationMs: Math.max(0, numberOf(value.durationMs)),
    isStream: value.isStream === true,
    requesterId: typeof value.requesterId === "string" ? value.requesterId : null,
    artworkUrl: typeof value.artworkUrl === "string" ? value.artworkUrl : null,
  };
}

export function parsePlayer(data: unknown): PlayerView | null {
  if (!isRecord(data)) return null;
  if (data.player === null || data.player === undefined) return null;
  if (!isRecord(data.player)) return null;
  const player = data.player;
  const loop: LoopMode = player.loop === "track" || player.loop === "queue" ? player.loop : "off";
  return {
    voiceChannelId: typeof player.voiceChannelId === "string" ? player.voiceChannelId : null,
    playing: player.playing === true,
    paused: player.paused === true,
    volume: clampVolume(numberOf(player.volume, 100)),
    loop,
    autoplay: player.autoplay === true,
    waiting: player.waiting === true,
    positionMs: Math.max(0, numberOf(player.positionMs)),
    track: parseTrack(player.track),
    queueLength: Math.max(0, Math.floor(numberOf(player.queueLength))),
  };
}

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "0:00";
  const total = Math.floor(ms / 1000);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const ss = String(seconds).padStart(2, "0");
  if (hours > 0) return `${hours}:${String(minutes).padStart(2, "0")}:${ss}`;
  return `${minutes}:${ss}`;
}

export function titleText(title: string, t: Translate): string {
  return title.length > 0 ? title : t("PANEL_UNKNOWN_TITLE");
}

export function authorText(author: string | null, t: Translate): string {
  return author && author.trim().length > 0 ? author : t("PANEL_UNKNOWN_ARTIST");
}

export function progressOf(player: PlayerView, elapsedMs: number): { position: number; duration: number } | null {
  const track = player.track;
  if (!track || track.isStream || track.durationMs <= 0) return null;
  const elapsed = player.playing && !player.paused && !player.waiting ? Math.max(0, elapsedMs) : 0;
  return { position: Math.min(track.durationMs, player.positionMs + elapsed), duration: track.durationMs };
}
