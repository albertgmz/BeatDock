// Catches the stalls Lavalink does not report (trackStuck/trackError are handled in events.ts): the player
// says it is playing but its position stops moving. Per track it escalates by attempt: nudge in place,
// replay from the last good position, then give up and tell the channel. Presentation-free.
import { type LavalinkManager, type Player, ReconnectionState } from "lavalink-client";
import type { MessageKey } from "../i18n.ts";
import { assertPlayerResponse } from "../lavalink/recovery.ts";
import { logger } from "../logger.ts";
import { driftMeter } from "../runtime.ts";
import { clearRestart, markRestart } from "./events.ts";

const DEFAULT_INTERVAL_MS = 5000;
const DEFAULT_STUCK_MS = 20_000;

export interface WatchdogDeps {
  notify(guildId: string, key: MessageKey): Promise<void>;
  // A bot alone in its channel does not advance; that is no stall.
  isAlone(guildId: string): boolean;
}

export interface WatchdogOptions {
  intervalMs?: number;
  // No progress for this long is a stall; progress for this long after a recovery step is a recovery.
  stuckMs?: number;
  // Monotonic milliseconds.
  now?: () => number;
}

export interface Watchdog {
  // One interval's check; a tick more than an interval late does nothing.
  tick(): void;
  stop(): void;
}

interface Watch {
  encoded: string;
  position: number;
  // When the position last moved or the last recovery step ran.
  since: number;
  // When the position started moving after the last recovery step.
  movingSince: number | undefined;
  attempts: number;
  gaveUp: boolean;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// Every deliberate teardown (/stop, kick, empty channel, queue end) clears the voice channel or flags the
// destroy before the player leaves the manager; such a player must never be touched, let alone rejoined.
function isLive(manager: LavalinkManager, player: Player): boolean {
  if (manager.getPlayer(player.guildId) !== player || player.voiceChannelId === null) return false;
  return player.getData<boolean>("internal_destroystatus") !== true;
}

// A node that is down or reconnecting is recovery.ts's job.
function nodeUsable(player: Player): boolean {
  return player.node.connected && player.node.reconnectionState === ReconnectionState.IDLE;
}

function watchableTrack(manager: LavalinkManager, player: Player): string | undefined {
  const track = player.queue.current;
  if (!track?.encoded || track.info.isStream || !player.playing || player.paused) return undefined;
  return isLive(manager, player) && nodeUsable(player) ? track.encoded : undefined;
}

// Any position change counts as movement; only movement sustained for a full window undoes the escalation,
// so a jump caused by the watchdog's own seek does not.
function observe(watch: Watch, position: number, now: number, stuckMs: number): void {
  if (position === watch.position) return;
  watch.position = position;
  watch.since = now;
  watch.movingSince ??= now;
  if (now - watch.movingSince < stuckMs) return;
  watch.attempts = 0;
  watch.gaveUp = false;
}

async function nudge(player: Player, watch: Watch): Promise<string> {
  if (player.connected === false) {
    await player.connect();
    return "rejoined voice";
  }
  await player.seek(watch.position);
  return `seeked to ${watch.position}ms`;
}

async function replay(player: Player, watch: Watch): Promise<string> {
  markRestart(player, watch.encoded);
  try {
    const result: unknown = await player.node.updatePlayer({
      guildId: player.guildId,
      noReplace: false,
      playerOptions: { track: { encoded: watch.encoded, userData: player.queue.current?.userData }, position: watch.position },
    });
    assertPlayerResponse(result);
  } catch (error) {
    clearRestart(player);
    throw error;
  }
  return `replayed from ${watch.position}ms`;
}

async function recover(manager: LavalinkManager, player: Player, watch: Watch, deps: WatchdogDeps): Promise<void> {
  const { guildId } = player;
  // A PATCH re-creates a player Lavalink already deleted, so nothing goes out for one destroyed since the check.
  if (!isLive(manager, player)) return;
  if (watch.attempts >= 3) {
    watch.gaveUp = true;
    logger.error(`Playback in guild ${guildId} is still stuck at ${watch.position}ms after recovery; giving up.`);
    await deps.notify(guildId, "PLAYBACK_STUCK");
    return;
  }
  const action = await (watch.attempts === 1 ? nudge(player, watch) : replay(player, watch));
  logger.warn(`Playback in guild ${guildId} was stuck at ${watch.position}ms; ${action}.`);
}

interface WatchState {
  watches: Map<string, Watch>;
  stuckMs: number;
}

function check(manager: LavalinkManager, deps: WatchdogDeps, state: WatchState, now: number): void {
  const { watches, stuckMs } = state;
  for (const player of manager.players.values()) {
    const encoded = deps.isAlone(player.guildId) ? undefined : watchableTrack(manager, player);
    let watch = watches.get(player.guildId);
    if (encoded === undefined || watch?.encoded !== encoded) {
      watch = encoded === undefined ? undefined : { encoded, position: player.lastPosition, since: now, movingSince: undefined, attempts: 0, gaveUp: false };
      if (watch) watches.set(player.guildId, watch);
      else watches.delete(player.guildId);
      continue;
    }
    observe(watch, player.lastPosition, now, stuckMs);
    if (watch.gaveUp || now - watch.since < stuckMs) continue;
    // Escalation counts attempts, so nothing the step does to the position can reset it.
    watch.attempts++;
    watch.since = now;
    watch.movingSince = undefined;
    recover(manager, player, watch, deps).catch((error: unknown) => logger.warn(`Stuck-playback recovery failed in guild ${player.guildId}: ${errorMessage(error)}`));
  }
}

export function createWatchdog(manager: LavalinkManager, deps: WatchdogDeps, options: WatchdogOptions = {}): Watchdog {
  const intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS;
  const stuckMs = options.stuckMs ?? DEFAULT_STUCK_MS;
  const now = options.now ?? (() => performance.now());
  const watches = new Map<string, Watch>();
  const forget = (player: Player): void => void watches.delete(player.guildId);
  manager.on("playerDestroy", forget);
  const drift = driftMeter(intervalMs, now);
  return {
    tick: () => {
      // A late tick means a blocked event loop, with playerUpdates possibly still queued behind it: a false stall.
      if (drift() > intervalMs) return;
      check(manager, deps, { watches, stuckMs }, now());
    },
    stop: () => void manager.off("playerDestroy", forget),
  };
}

// Returns the stop function.
export function startWatchdog(manager: LavalinkManager, deps: WatchdogDeps, options: WatchdogOptions = {}): () => void {
  const watchdog = createWatchdog(manager, deps, options);
  const timer = setInterval(() => watchdog.tick(), options.intervalMs ?? DEFAULT_INTERVAL_MS);
  return () => {
    clearInterval(timer);
    watchdog.stop();
  };
}
