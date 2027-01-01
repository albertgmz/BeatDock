// Every playback rule shared by slash commands, buttons and the web API. Presentation-free:
// each action returns a message key instead of replying.
import {
  type EQBand,
  EQList,
  type FilterManager,
  type Player,
  type PlayerFilters,
  type RepeatMode,
  type SearchResult,
  type Track,
  type TrackRequester,
  type UnresolvedTrack,
} from "lavalink-client";
import type { MessageKey } from "../i18n.ts";
import { assertPlayerResponse } from "../lavalink/recovery.ts";
import { findRadioTracks, recentIdentifiers } from "./autoplay.ts";
import { moveHeldTrack, wakeTrack } from "./hold.ts";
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

// play() only hands back Lavalink's answer, which says whether it took the track, when it is given the track.
async function playTrack(player: Player, options: { clientTrack: QueueTrack; paused?: boolean }): Promise<void> {
  assertPlayerResponse(await player.play({ ...options, position: 0 }));
}

// A paused track stays paused; a player without a track starts even if it was paused while idle.
const needsStart = (player: Player): boolean => !player.queue.current || (!player.playing && !player.paused);

// Starts an idle player. When that fails the request's own tracks are dropped, so a retry does not queue them twice;
// tracks from other requests stay for the next start.
async function start(player: Player, batch: readonly QueueTrack[]): Promise<void> {
  // No await before play(): a concurrent request must not find the player still idle.
  const track = player.queue.current ?? player.queue.tracks.shift();
  if (!track) return;
  try {
    await playTrack(player, { clientTrack: track, paused: false });
  } catch (error) {
    if (player.queue.current === track) {
      player.queue.current = batch.includes(track) ? null : (track as Track);
      // lavalink-client marks the player as playing before Lavalink answers.
      player.playing = false;
    }
    const others = player.queue.tracks.filter((queued) => !batch.includes(queued));
    await player.queue.splice(0, player.queue.tracks.length, others);
    throw error;
  }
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
  if (needsStart(player)) await start(player, batch.tracks);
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
  const hasNext = player.queue.tracks.length > 0;
  if (!hasNext && !ctx.state.isAutoplay(player.guildId)) return fail("QUEUE_EMPTY");
  await wakeTrack(player);
  // Without a next track, ends the last one without throwing so the library hands over to autoplay.
  await (hasNext ? player.skip() : player.skip(0, false));
  return done(player, ctx, "SONG_SKIPPED");
}

export async function back(player: Player | undefined, ctx: ActionContext): Promise<ActionResult<{ track: Track }>> {
  if (!player) return NOTHING_PLAYING;
  const previous = await player.queue.shiftPrevious();
  if (!previous) return fail("NO_PREVIOUS_SONG");
  const { current } = player.queue;
  // Flagged so the library does not push it onto the history again when it ends.
  previous.pluginInfo.clientData = { previousTrack: true, ...previous.pluginInfo.clientData };
  try {
    await playTrack(player, { clientTrack: previous });
  } catch (error) {
    // Lavalink is still on the current track.
    player.queue.current = current;
    player.queue.previous.unshift(previous);
    throw error;
  }
  // The replaced track goes back in front so a skip returns to it.
  if (current) await player.queue.add(current, 0);
  return { ...done(player, ctx, "PLAYING_PREVIOUS", [previous.info.title || null]), track: previous };
}

export async function stop(player: Player | undefined, ctx: ActionContext): Promise<ActionResult> {
  if (!player) return NOTHING_PLAYING;
  ctx.state.resetAutoplay(player.guildId);
  ctx.lifecycle.clearGuild(player.guildId);
  await player.destroy();
  return { ok: true, key: "STOPPED_PLAYBACK" };
}

// A new object per 24/7 stop: that player stays, so nothing else tells a stop from a song that ended.
const LAST_STOP_KEY = "beatdock_last_stop";

// 24/7 mode's stop: playback ends and the queue empties, but the bot stays in voice.
export async function stopInVoice(player: Player | undefined, ctx: ActionContext): Promise<ActionResult> {
  if (!player) return NOTHING_PLAYING;
  player.setData(LAST_STOP_KEY, {});
  ctx.state.resetAutoplay(player.guildId);
  ctx.lifecycle.clearGuild(player.guildId);
  await wakeTrack(player);
  // stopPlaying's flags are cleared only by the queue end it causes, which an idle player never gets.
  if (player.queue.current) await player.stopPlaying(true, false);
  else await player.queue.splice(0, player.queue.tracks.length);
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

// Queues the YouTube mix of a song (the current one by default) behind what is queued. Autoplay takes it from there.
export async function radio(
  player: Player | undefined,
  ctx: ActionContext,
  { target, song = player?.queue.current }: { target: number; song?: Track | null },
): Promise<ActionResult> {
  if (!player || !song) return NOTHING_PLAYING;
  const title = song.info.title || null;
  const lastStop = player.getData(LAST_STOP_KEY);
  const found = await findRadioTracks(player, song, target);
  // Stopped while the mix was loading.
  const stopped = player.LavalinkManager.getPlayer(player.guildId) !== player || player.getData(LAST_STOP_KEY) !== lastStop;
  if (stopped) return NOTHING_PLAYING;
  if (found.length === 0) return { ok: false, key: "RADIO_UNAVAILABLE", args: [title] };
  await setAutoplay(player, ctx, true);
  // Another radio may have queued the same mix meanwhile.
  const known = recentIdentifiers(player);
  const tracks = found.filter((track) => !known.has(track.info.identifier));
  await player.queue.add(tracks);
  if (needsStart(player)) await start(player, tracks);
  return done(player, ctx, "RADIO_STARTED", [title, tracks.length]);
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
  await wakeTrack(player);
  await player.queue.splice(0, index);
  await player.skip();
  return { ...done(player, ctx, "QUEUE_JUMPED", [target.info.title || null]), track: target };
}

// player.seek() drops Lavalink's answer, which says whether it moved the track.
async function movePosition(player: Player, position: number): Promise<void> {
  assertPlayerResponse(await player.node.updatePlayer({ guildId: player.guildId, playerOptions: { position } }));
}

// With `trackUri`, only while that track is the current one.
export async function seek(player: Player | undefined, ctx: ActionContext, positionMs: number, trackUri?: string): Promise<ActionResult> {
  const info = player?.queue.current?.info;
  if (!player || !info) return NOTHING_PLAYING;
  if (trackUri !== undefined && trackUri !== info.uri) return fail("SEEK_TRACK_CHANGED");
  if (info.isStream || !info.isSeekable) return fail("SEEK_UNAVAILABLE");
  const position = Math.min(positionMs, info.duration);
  if (!moveHeldTrack(player, position)) await movePosition(player, position);
  return done(player, ctx, "SEEKED");
}

// The library's clock runs on between two reports of a paused player.
const currentPosition = (player: Player): number => (player.paused ? player.lastPosition : player.position);

// True when moving that far forward leaves the current song behind.
export function endsSong(player: Player, stepMs: number): boolean {
  const info = player.queue.current?.info;
  return !!info && !info.isStream && info.isSeekable && currentPosition(player) + stepMs >= info.duration;
}

export function seekBy(player: Player, ctx: ActionContext, stepMs: number): Promise<ActionResult> {
  return seek(player, ctx, Math.max(0, currentPosition(player) + stepMs));
}

// Positions count from 1, as /queue shows them. Single-song edits are allowed during autoplay.
function positionRefusal(player: Player, positions: readonly number[]): Failure | undefined {
  const { length } = player.queue.tracks;
  if (length === 0) return fail("QUEUE_EMPTY");
  const valid = positions.every((position) => Number.isInteger(position) && position >= 1 && position <= length);
  return valid ? undefined : { ok: false, key: "QUEUE_POSITION_INVALID", args: [length] };
}

export async function removeTrack(player: Player, ctx: ActionContext, position: number): Promise<ActionResult> {
  const refusal = positionRefusal(player, [position]);
  if (refusal) return refusal;
  const title = player.queue.tracks[position - 1]?.info.title || null;
  await player.queue.splice(position - 1, 1);
  return done(player, ctx, "SONG_REMOVED", [title]);
}

export async function moveTrack(player: Player, ctx: ActionContext, { from, to }: { from: number; to: number }): Promise<ActionResult> {
  const refusal = positionRefusal(player, [from, to]);
  if (refusal) return refusal;
  const tracks = [...player.queue.tracks];
  const moved = tracks.splice(from - 1, 1);
  tracks.splice(to - 1, 0, ...moved);
  // One splice: a song that ends meanwhile never finds the moved one missing.
  await player.queue.splice(0, tracks.length, tracks);
  return done(player, ctx, "SONG_MOVED", [moved[0]?.info.title || null, to]);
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

// The /filter choices as in 2.x. "bassboost" is an EQ preset too: one preset at a time, picking another replaces it.
const EQ_PRESETS = {
  bassboost: EQList.BassboostMedium,
  bassboost_low: EQList.BassboostLow,
  bassboost_high: EQList.BassboostHigh,
  rock: EQList.Rock,
  pop: EQList.Pop,
  electronic: EQList.Electronic,
  gaming: EQList.Gaming,
  classic: EQList.Classic,
  fullsound: EQList.FullSound,
  bettermusic: EQList.BetterMusic,
} as const satisfies Record<string, EQBand[]>;

type EffectFlag = "nightcore" | "vaporwave" | "rotation" | "karaoke" | "tremolo" | "vibrato" | "lowPass";

interface Effect {
  flag: EffectFlag;
  toggle(fm: FilterManager): Promise<unknown>;
}

const EFFECTS = {
  nightcore: { flag: "nightcore", toggle: (fm) => fm.toggleNightcore() },
  vaporwave: { flag: "vaporwave", toggle: (fm) => fm.toggleVaporwave() },
  "8d": { flag: "rotation", toggle: (fm) => fm.toggleRotation(0.2) },
  karaoke: { flag: "karaoke", toggle: (fm) => fm.toggleKaraoke() },
  tremolo: { flag: "tremolo", toggle: (fm) => fm.toggleTremolo() },
  vibrato: { flag: "vibrato", toggle: (fm) => fm.toggleVibrato() },
  lowpass: { flag: "lowPass", toggle: (fm) => fm.toggleLowPass() },
} as const satisfies Record<string, Effect>;

export type EqPreset = keyof typeof EQ_PRESETS;
export type EffectFilter = keyof typeof EFFECTS;

export const isEqPreset = (key: string): key is EqPreset => Object.hasOwn(EQ_PRESETS, key);
export const isEffectFilter = (key: string): key is EffectFilter => Object.hasOwn(EFFECTS, key);

// Player custom data, so the choice lives and dies with the player.
const EQ_PRESET_KEY = "activeEqPreset";

export interface FilterView {
  filterManager: { filters: Pick<PlayerFilters, EffectFlag> };
  getData<T>(key: string): T;
}

export function isFilterActive(player: FilterView, key: EqPreset | EffectFilter): boolean {
  if (isEqPreset(key)) return player.getData<unknown>(EQ_PRESET_KEY) === key;
  return player.filterManager.filters[EFFECTS[key].flag];
}

// Picking the active preset again flattens the EQ.
export async function applyEqPreset(player: Player | undefined, ctx: ActionContext, preset: EqPreset): Promise<ActionResult> {
  if (!player) return NOTHING_PLAYING;
  if (isFilterActive(player, preset)) {
    await player.filterManager.clearEQ();
    player.deleteData(EQ_PRESET_KEY);
    return done(player, ctx, "FILTER_REMOVED", [preset]);
  }
  await player.filterManager.setEQ(EQ_PRESETS[preset]);
  player.setData(EQ_PRESET_KEY, preset);
  return done(player, ctx, "FILTER_APPLIED", [preset]);
}

export async function toggleFilter(player: Player | undefined, ctx: ActionContext, filter: EffectFilter): Promise<ActionResult> {
  if (!player) return NOTHING_PLAYING;
  await EFFECTS[filter].toggle(player.filterManager);
  return done(player, ctx, isFilterActive(player, filter) ? "FILTER_APPLIED" : "FILTER_REMOVED", [filter]);
}

export async function resetFilters(player: Player | undefined, ctx: ActionContext): Promise<ActionResult> {
  if (!player) return NOTHING_PLAYING;
  // resetFilters keeps the EQ bands, which left the 2.x preset playing after a reset.
  await player.filterManager.clearEQ();
  await player.filterManager.resetFilters();
  player.deleteData(EQ_PRESET_KEY);
  return done(player, ctx, "FILTER_RESET");
}
