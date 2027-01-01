// Playback rules driven by lavalink-client events. Presentation-free: everything that touches
// Discord is an injected callback.
import {
  DestroyReasons,
  type LavalinkManager,
  type Player,
  type Track,
  type TrackEndEvent,
  type TrackExceptionEvent,
  type TrackStuckEvent,
  type UnresolvedTrack,
} from "lavalink-client";
import type { Config } from "../config.ts";
import type { MessageKey } from "../i18n.ts";
import { logger } from "../logger.ts";
import type { Args } from "./actions.ts";
import { type AutoplayPlayer, findAutoplayTracks } from "./autoplay.ts";
import { endedOnFailure, type FailureTracker } from "./failures.ts";
import type { PlayerLifecycle } from "./lifecycle.ts";
import type { PlayerState } from "./state.ts";

const TRACK_END_CLEANUP_DELAY_MS = 500;
const AUTOPLAY_GRACE_MS = 5000;

type QueueTrack = Track | UnresolvedTrack;
type QueueEndPayload = TrackEndEvent | TrackStuckEvent | TrackExceptionEvent;

export interface PlayerEventDeps {
  state: PlayerState;
  // Its update callback is what refreshes the player message.
  lifecycle: PlayerLifecycle;
  failures: FailureTracker;
  // cleanupGuild runs right after an end-of-queue notice, so notify must read the channel synchronously.
  notify(guildId: string, key: MessageKey, args?: Args): Promise<void>;
  updatePresence(activeCount: number): void;
  cleanupGuild(guildId: string): void;
  // Playback history; synchronous, and a throw is logged, never fatal.
  recordPlayed(guildId: string, track: Track): void;
  // 24/7 mode: the guild's player never leaves voice on its own.
  isAlwaysOn(guildId: string): boolean;
  // The bot's own Lavalink runs an application.yml from another version, the usual reason nothing plays after an update.
  isConfigOutdated(player: Player): boolean;
  // How long an idle player stays in voice after its queue ended.
  idleDestroyMs: number;
}

interface Notice {
  key: MessageKey;
  args?: Args;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function notify(deps: PlayerEventDeps, guildId: string, { key, args }: Notice): void {
  deps.notify(guildId, key, args).catch((error: unknown) => logger.debug(`Player notice failed: ${errorMessage(error)}`));
}

function notifyFailure(deps: PlayerEventDeps, player: Player, notice: Notice): void {
  notify(deps, player.guildId, notice);
  if (deps.isConfigOutdated(player)) notify(deps, player.guildId, { key: "LAVALINK_CONFIG_OUTDATED" });
}

function cleanup(deps: PlayerEventDeps, guildId: string): void {
  deps.lifecycle.clearGuild(guildId);
  deps.state.forgetGuild(guildId);
  deps.failures.clearGuild(guildId);
  deps.cleanupGuild(guildId);
  deps.updatePresence(deps.state.activeCount);
}

// Recovery and the watchdog re-send the current track; the start that follows is the same play, not a new one.
// Kept on the player, so a destroyed player takes its mark with it.
const RESTART_KEY = "restartPending";

export function markRestart(player: Player, encoded: string | undefined): void {
  player.setData(RESTART_KEY, encoded);
}

// For a restart whose request failed, so no start will consume the mark.
export function clearRestart(player: Player): void {
  player.deleteData(RESTART_KEY);
}

function isRestart(player: Player, track: Track): boolean {
  const restarted = player.getData<string>(RESTART_KEY);
  clearRestart(player);
  return restarted !== undefined && restarted === track.encoded;
}

function recordStart(deps: PlayerEventDeps, player: Player, track: Track | null): void {
  if (!track || isRestart(player, track)) return;
  try {
    deps.recordPlayed(player.guildId, track);
  } catch (error) {
    logger.warn(`Could not save the track to the playback history: ${errorMessage(error)}`);
  }
}

function onTrackStart(deps: PlayerEventDeps, player: Player, track: Track | null): void {
  recordStart(deps, player, track);
  deps.lifecycle.clearQueueEnd(player.guildId);
  deps.lifecycle.clearIdleDestroy(player.guildId);
  deps.state.trackStarted(player.guildId);
  deps.lifecycle.schedulePlayerUpdate(player.guildId, 0);
  deps.updatePresence(deps.state.activeCount);
  logger.track(`Now playing: ${track?.info.title} — ${track?.info.author}`);
}

function onTrackEnd(deps: PlayerEventDeps, player: Player, track: Track | null, payload: TrackEndEvent): void {
  logger.debug(`Track ended: ${track?.info.title} (reason: ${payload.reason})`);
  if (payload.reason === "replaced" || payload.reason === "stopped") return;
  const guildId = player.guildId;
  setTimeout(() => {
    if (player.queue.current) deps.lifecycle.schedulePlayerUpdate(guildId, 0);
    else if (!deps.state.isAutoplay(guildId)) cleanup(deps, guildId);
  }, TRACK_END_CLEANUP_DELAY_MS);
  if (payload.reason === "finished") deps.failures.recordSuccess(guildId);
}

interface EndedQueue {
  player: Player;
  track: QueueTrack | null;
  payload: QueueEndPayload;
}

// The breaker already explains a systemic outage, so a per-track notice on top would be noise.
function notifyEnd(deps: PlayerEventDeps, { player, track, payload }: EndedQueue): void {
  if (deps.failures.hasNotified(player.guildId)) return;
  if (endedOnFailure(payload)) notifyFailure(deps, player, { key: "TRACK_UNPLAYABLE", args: [track?.info.title || null] });
  else notify(deps, player.guildId, { key: "QUEUE_ENDED" });
}

export const isBusy = (player: Pick<Player, "queue" | "playing"> | undefined): boolean => Boolean(player?.queue.current || player?.playing);

// Replaces lavalink-client's onEmptyQueue.destroyAfterMs, which applies to every player alike.
// 24/7 is checked when scheduling and again when the timer fires.
export function scheduleIdleDestroy(
  deps: Pick<PlayerEventDeps, "lifecycle" | "isAlwaysOn">,
  manager: Pick<LavalinkManager, "getPlayer">,
  guildId: string,
  delayMs: number,
): void {
  if (deps.isAlwaysOn(guildId)) return;
  deps.lifecycle.scheduleIdleDestroy(guildId, delayMs, () => {
    const player = manager.getPlayer(guildId);
    if (!player || isBusy(player) || deps.isAlwaysOn(guildId)) return;
    player.destroy(DestroyReasons.QueueEmpty).catch((error: unknown) => logger.debug(`Failed to destroy idle player: ${errorMessage(error)}`));
  });
}

function onQueueEnd(deps: PlayerEventDeps, manager: LavalinkManager, ended: EndedQueue): void {
  const { guildId } = ended.player;
  deps.lifecycle.clearQueueEnd(guildId);
  const finish = (elapsedMs: number): void => {
    notifyEnd(deps, ended);
    cleanup(deps, guildId);
    scheduleIdleDestroy(deps, manager, guildId, Math.max(0, deps.idleDestroyMs - elapsedMs));
  };
  if (!deps.state.isAutoplay(guildId)) {
    finish(0);
    return;
  }
  // Autoplay gets a grace period to queue something before the guild is torn down.
  deps.lifecycle.scheduleQueueEnd(guildId, AUTOPLAY_GRACE_MS, () => {
    if (isBusy(manager.getPlayer(guildId))) return;
    finish(AUTOPLAY_GRACE_MS);
  });
}

// A systemic source outage fails every track the instant it starts; autoSkip drains the queue and
// autoplay refills it with more of the same, forever. Trip once per streak: kill autoplay, stop, say so.
async function onPlaybackFailure(deps: PlayerEventDeps, player: Player, track: QueueTrack | null, detail: string): Promise<void> {
  const guildId = player.guildId;
  const { consecutive, shouldNotify } = deps.failures.recordFailure(guildId);
  logger.error(`Playback failed (${consecutive} in a row): ${track?.info.title} — ${detail}`);
  if (!shouldNotify) return;

  logger.error(
    `Playback failed ${consecutive} times in a row in guild ${guildId}; stopping playback.\n` +
      `  - Is the source blocked?  docker compose logs lavalink | grep -iE "AllClientsFailed|Sign in to confirm"\n` +
      `  - Is the config current?  docker compose exec lavalink cat /opt/Lavalink/application.yml`,
  );
  deps.state.setAutoplay(guildId, false);
  // Races the autoSkip already in flight; if it loses, the next failure is counted and the queue drains anyway.
  await player.stopPlaying().catch((error: unknown) => logger.debug(`Failed to stop player after repeated failures: ${errorMessage(error)}`));
  notifyFailure(deps, player, { key: "PLAYBACK_UNAVAILABLE" });
}

// Resolve failures arrive as a raw Error rather than a Lavalink exception payload.
function failureDetail(payload: TrackExceptionEvent | Error): string {
  if (payload instanceof Error) return payload.message;
  return payload.exception?.message || payload.error || "Unknown error";
}

export function registerPlayerEvents(manager: LavalinkManager, deps: PlayerEventDeps): void {
  manager.on("trackStart", (player, track) => onTrackStart(deps, player, track));
  manager.on("trackEnd", (player, track, payload) => onTrackEnd(deps, player, track, payload));
  manager.on("queueEnd", (player, track, payload) => onQueueEnd(deps, manager, { player, track, payload }));
  manager.on("trackStuck", (player, track, payload) => {
    void onPlaybackFailure(deps, player, track, `stuck for ${payload.thresholdMs}ms`);
  });
  manager.on("trackError", (player, track, payload: TrackExceptionEvent | Error) => {
    void onPlaybackFailure(deps, player, track, failureDetail(payload));
  });
  // /stop, an empty channel and a kick destroy the player without a queue end; this catches every teardown.
  manager.on("playerDestroy", (player) => {
    deps.failures.clearGuild(player.guildId);
    deps.lifecycle.clearIdleDestroy(player.guildId);
  });
}

export interface AutoplayTarget extends AutoplayPlayer {
  guildId: string;
  queue: AutoplayPlayer["queue"] & { add(tracks: QueueTrack[]): Promise<unknown> };
}

// For playerOptions.onEmptyQueue.autoPlayFunction.
export function autoplayFunction(
  state: PlayerState,
  config: Pick<Config, "autoplayTargetCount">,
): (player: AutoplayTarget, lastPlayed: Track) => Promise<void> {
  return async (player, lastPlayed) => {
    if (!state.isAutoplay(player.guildId)) return;
    try {
      const tracks = await findAutoplayTracks(player, lastPlayed, config.autoplayTargetCount);
      // The guild may have turned autoplay off while the mix was loading.
      if (!state.isAutoplay(player.guildId) || tracks.length === 0) return;
      await player.queue.add(tracks);
    } catch (error) {
      logger.error("Autoplay failed:", error);
    }
  };
}
