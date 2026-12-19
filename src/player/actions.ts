// Every playback rule shared by slash commands, buttons and the web API. Presentation-free:
// each action returns a message key instead of replying.
import type { Player, RepeatMode, SearchResult, Track, TrackRequester, UnresolvedTrack } from "lavalink-client";
import type { MessageKey } from "../i18n.ts";
import type { PlayerLifecycle } from "./lifecycle.ts";
import type { PlayerState } from "./state.ts";

// null stands for a missing track or playlist title: the presentation layer shows UNKNOWN_TITLE.
export type Args = (string | number | null)[];
type QueueTrack = Track | UnresolvedTrack;

interface Ok {
  ok: true;
  key: MessageKey;
  args?: Args;
}

interface Failure {
  ok: false;
  key: MessageKey;
  args?: Args;
}

export type ActionResult<T extends object = object> = (Ok & T) | Failure;

export interface ActionContext {
  state: PlayerState;
  lifecycle: PlayerLifecycle;
}

export interface Page<T> {
  items: T[];
  currentPage: number;
  totalPages: number;
  totalItems: number;
  hasNext: boolean;
  hasPrevious: boolean;
  startIndex: number;
  endIndex: number;
}

export interface NowPlayingSnapshot {
  track: Track;
  volume: number;
  paused: boolean;
  repeatMode: RepeatMode;
  autoplay: boolean;
  queueLength: number;
}

const REFRESH_DELAY_MS = 100;
const QUEUE_PAGE_SIZE = 9;

const LOOP_ORDER: Record<RepeatMode, RepeatMode> = { off: "track", track: "queue", queue: "off" };
const LOOP_KEYS: Record<RepeatMode, MessageKey> = {
  off: "LOOP_DISABLED",
  track: "LOOP_TRACK_ENABLED",
  queue: "LOOP_QUEUE_ENABLED",
};

const fail = (key: MessageKey): Failure => ({ ok: false, key });
const NOTHING_PLAYING = { ok: false, key: "NOTHING_PLAYING" } as const;

// Successful changes refresh the player message once the library state has settled.
function done(player: Player, ctx: ActionContext, key: MessageKey, args?: Args): Ok {
  ctx.lifecycle.schedulePlayerUpdate(player.guildId, REFRESH_DELAY_MS);
  return args ? { ok: true, key, args } : { ok: true, key };
}

// A search result (a playlist queues every track, anything else its first) or one picked track.
export type EnqueueInput = Track | Pick<SearchResult, "loadType" | "tracks" | "playlist">;

export interface EnqueueOptions {
  next?: boolean;
  requester: TrackRequester;
}

interface Batch {
  tracks: Track[];
  title: string | null;
  playlist: boolean;
}

const ENQUEUE_KEYS = {
  track: { queued: "SONG_ADDED", next: "SONG_ADDED_NEXT" },
  playlist: { queued: "PLAYLIST_ADDED", next: "PLAYLIST_ADDED_NEXT" },
} as const satisfies Record<string, Record<string, MessageKey>>;

function toBatch(input: EnqueueInput): Batch | undefined {
  if (!("loadType" in input)) return { tracks: [input], title: input.info.title || null, playlist: false };
  if (input.loadType === "playlist") {
    return input.tracks.length > 0 ? { tracks: input.tracks, title: input.playlist?.title || null, playlist: true } : undefined;
  }
  const [first] = input.tracks;
  return first && { tracks: [first], title: first.info.title || null, playlist: false };
}

export async function enqueue(
  player: Player,
  input: EnqueueInput,
  { next = false, requester }: EnqueueOptions,
): Promise<ActionResult<{ tracks: Track[] }>> {
  const batch = toBatch(input);
  if (!batch) return fail("NO_RESULTS");
  for (const track of batch.tracks) track.requester = requester;
  await player.queue.add(batch.tracks, next ? 0 : undefined);
  if (!player.playing) await player.play();
  const key = ENQUEUE_KEYS[batch.playlist ? "playlist" : "track"][next ? "next" : "queued"];
  return { ok: true, key, args: [batch.title], tracks: batch.tracks };
}

export function nextLoopMode(mode: RepeatMode): RepeatMode {
  return LOOP_ORDER[mode];
}

export function clampVolume(level: number, fallback: number): number {
  if (!Number.isFinite(level)) return fallback;
  return Math.max(0, Math.min(100, Math.trunc(level)));
}

export function paginate<T>(items: readonly T[], page: number, perPage = QUEUE_PAGE_SIZE): Page<T> {
  const totalItems = items.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / perPage));
  const currentPage = Math.max(1, Math.min(page, totalPages));
  const startIndex = (currentPage - 1) * perPage;
  const endIndex = Math.min(startIndex + perPage, totalItems);
  return {
    items: items.slice(startIndex, endIndex),
    currentPage,
    totalPages,
    totalItems,
    hasNext: currentPage < totalPages,
    hasPrevious: currentPage > 1,
    startIndex,
    endIndex,
  };
}

export async function pause(player: Player | undefined, ctx: ActionContext): Promise<ActionResult> {
  if (!player) return NOTHING_PLAYING;
  if (player.paused) return fail("ALREADY_PAUSED");
  await player.pause();
  return done(player, ctx, "PAUSED");
}

export async function resume(player: Player | undefined, ctx: ActionContext): Promise<ActionResult> {
  if (!player) return NOTHING_PLAYING;
  if (!player.paused) return fail("ALREADY_PLAYING");
  await player.resume();
  return done(player, ctx, "RESUMED");
}

export function togglePause(player: Player | undefined, ctx: ActionContext): Promise<ActionResult> {
  return player?.paused ? resume(player, ctx) : pause(player, ctx);
}

export async function skip(player: Player | undefined, ctx: ActionContext): Promise<ActionResult> {
  if (!player) return NOTHING_PLAYING;
  if (player.queue.tracks.length > 0) {
    await player.skip();
  } else if (ctx.state.isAutoplay(player.guildId)) {
    // Ends the last track without throwing so the library hands over to autoplay.
    await player.skip(0, false);
  } else {
    return fail("QUEUE_EMPTY");
  }
  return done(player, ctx, "SONG_SKIPPED");
}

export async function back(player: Player | undefined, ctx: ActionContext): Promise<ActionResult<{ track: Track }>> {
  if (!player) return NOTHING_PLAYING;
  const previous = await player.queue.shiftPrevious();
  if (!previous) return fail("NO_PREVIOUS_SONG");
  // The current track goes back in front so a skip returns to it.
  if (player.queue.current) await player.queue.add(player.queue.current, 0);
  // Flagged so the library does not push it onto the history again when it ends.
  previous.pluginInfo.clientData = { previousTrack: true, ...previous.pluginInfo.clientData };
  await player.play({ clientTrack: previous });
  return { ...done(player, ctx, "PLAYING_PREVIOUS", [previous.info.title || null]), track: previous };
}

export async function stop(player: Player | undefined, ctx: ActionContext): Promise<ActionResult> {
  if (!player) return NOTHING_PLAYING;
  ctx.state.resetAutoplay(player.guildId);
  ctx.lifecycle.clearGuild(player.guildId);
  await player.destroy();
  return { ok: true, key: "STOPPED_PLAYBACK" };
}

// Shared guard for actions that rearrange the queue, which autoplay owns while it is on.
function queueEditRefusal(player: Player, ctx: ActionContext): Failure | undefined {
  if (player.queue.tracks.length === 0) return fail("QUEUE_EMPTY");
  if (ctx.state.isAutoplay(player.guildId)) return fail("AUTOPLAY_BLOCKS_ACTION");
  return undefined;
}

export async function shuffle(player: Player | undefined, ctx: ActionContext): Promise<ActionResult> {
  if (!player) return NOTHING_PLAYING;
  const refusal = queueEditRefusal(player, ctx);
  if (refusal) return refusal;
  await player.queue.shuffle();
  return done(player, ctx, "QUEUE_SHUFFLED");
}

export async function clear(player: Player | undefined, ctx: ActionContext): Promise<ActionResult> {
  if (!player) return NOTHING_PLAYING;
  const refusal = queueEditRefusal(player, ctx);
  if (refusal) return refusal;
  await player.queue.splice(0, player.queue.tracks.length);
  return done(player, ctx, "QUEUE_CLEARED");
}

export async function setLoop(player: Player | undefined, ctx: ActionContext, mode: RepeatMode): Promise<ActionResult> {
  if (!player) return NOTHING_PLAYING;
  if (ctx.state.isAutoplay(player.guildId)) return fail("AUTOPLAY_BLOCKS_ACTION");
  await player.setRepeatMode(mode);
  return done(player, ctx, LOOP_KEYS[mode]);
}

export function cycleLoop(player: Player | undefined, ctx: ActionContext): Promise<ActionResult> {
  return setLoop(player, ctx, nextLoopMode(player?.repeatMode ?? "off"));
}

export async function setVolume(player: Player | undefined, ctx: ActionContext, level: number): Promise<ActionResult> {
  if (!player) return NOTHING_PLAYING;
  const volume = clampVolume(level, player.volume);
  await player.setVolume(volume);
  return done(player, ctx, "VOLUME_SET", [volume]);
}

export async function setAutoplay(player: Player | undefined, ctx: ActionContext, enabled: boolean): Promise<ActionResult> {
  if (!player) return NOTHING_PLAYING;
  ctx.state.setAutoplay(player.guildId, enabled);
  // Autoplay takes over what plays next, so a loop would fight it.
  if (enabled && player.repeatMode !== "off") await player.setRepeatMode("off");
  return done(player, ctx, enabled ? "AUTOPLAY_ENABLED" : "AUTOPLAY_DISABLED");
}

export function toggleAutoplay(player: Player | undefined, ctx: ActionContext): Promise<ActionResult> {
  return setAutoplay(player, ctx, !(player && ctx.state.isAutoplay(player.guildId)));
}

export async function jumpTo(
  player: Player | undefined,
  ctx: ActionContext,
  index: number,
): Promise<ActionResult<{ track: QueueTrack }>> {
  if (!player) return NOTHING_PLAYING;
  const tracks = player.queue.tracks;
  if (tracks.length === 0) return fail("QUEUE_EMPTY");
  const target = Number.isInteger(index) ? tracks[index] : undefined;
  if (!target) return fail("QUEUE_JUMP_INVALID");
  await player.queue.splice(0, index);
  await player.skip();
  return { ...done(player, ctx, "QUEUE_JUMPED", [target.info.title || null]), track: target };
}

export function queuePage(player: Player | undefined, page: number): ActionResult<{ page: Page<QueueTrack> }> {
  if (!player) return NOTHING_PLAYING;
  const tracks = player.queue.tracks;
  if (tracks.length === 0) return fail("QUEUE_EMPTY");
  return { ok: true, key: "QUEUE_HEADER", args: [tracks.length], page: paginate(tracks, page) };
}

export function nowPlaying(player: Player | undefined, ctx: ActionContext): ActionResult<{ snapshot: NowPlayingSnapshot }> {
  const track = player?.queue.current;
  if (!player?.playing || !track) return NOTHING_PLAYING;
  const snapshot: NowPlayingSnapshot = {
    track,
    volume: player.volume,
    paused: player.paused,
    repeatMode: player.repeatMode,
    autoplay: ctx.state.isAutoplay(player.guildId),
    queueLength: player.queue.tracks.length,
  };
  return { ok: true, key: "PLAYER_NOW_PLAYING", snapshot };
}
