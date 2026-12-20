import type { LavalinkManager, LavalinkNode, Player, Track } from "lavalink-client";
import { logger } from "../logger.ts";
import { clearRestart, markRestart } from "../player/events.ts";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// A ready without resume on a node that already had a session means Lavalink restarted and lost its players.
function isFreshSession(node: LavalinkNode, payload: unknown): boolean {
  if (typeof payload !== "object" || payload === null) return false;
  const { op, resumed, sessionId } = payload as Record<string, unknown>;
  return op === "ready" && resumed !== true && node.sessionId !== null && node.sessionId !== sessionId;
}

// lavalink-client throws only on 404; any other Lavalink error comes back as the JSON body.
export function assertPlayerResponse(result: unknown): void {
  if (typeof result !== "object" || result === null) throw new Error("empty response from Lavalink");
  if ("guildId" in result) return;
  throw new Error("message" in result ? String(result.message) : "unexpected response from Lavalink");
}

// Lavalink answers the re-created track with a TrackStartEvent even when paused, and lavalink-client then marks the player as playing.
const pausedRecoveries = new WeakMap<Player, Track>();

function restorePause(player: Player, track: Track | null): void {
  const recovered = pausedRecoveries.get(player);
  if (!recovered) return;
  pausedRecoveries.delete(player);
  if (track !== recovered) return;
  player.paused = true;
  player.playing = false;
}

// A connection Lavalink never saw close keeps the old session, and its player, playing; request() ignores the 404 once it is gone.
async function deletePreviousPlayer(player: Player, previousSessionId: string): Promise<void> {
  try {
    await player.node.request(`/sessions/${previousSessionId}/players/${player.guildId}`, (options) => {
      options.method = "DELETE";
    });
  } catch (error) {
    logger.debug(`Could not delete the previous player for guild ${player.guildId}: ${errorMessage(error)}`);
  }
}

// The track and its position, when the player had one; an idle player (24/7 mode) gets back only its voice.
function trackOptions(player: Player, track: Track | null): object {
  if (!track) return {};
  if (player.paused) pausedRecoveries.set(player, track);
  markRestart(player, track.encoded);
  return { track: { encoded: track.encoded, userData: track.userData }, position: player.lastPosition };
}

async function recreatePlayer(player: Player, track: Track | null, previousSessionId: string): Promise<void> {
  await deletePreviousPlayer(player, previousSessionId);
  const result: unknown = await player.node.updatePlayer({
    guildId: player.guildId,
    noReplace: false,
    playerOptions: {
      ...trackOptions(player, track),
      paused: player.paused,
      volume: player.lavalinkVolume,
      voice: player.voice,
    },
  });
  assertPlayerResponse(result);
  await player.filterManager.applyPlayerFilters();
}

// Players with a track, and the idle ones of 24/7 guilds.
async function recoverPlayers(manager: LavalinkManager, node: LavalinkNode, previousSessionId: string, keepIdle: KeepIdle): Promise<void> {
  const players = [...manager.players.values()].filter(
    (player) => player.node.id === node.id && (player.queue.current !== null || keepIdle(player.guildId)),
  );
  await Promise.all(
    players.map(async (player) => {
      try {
        await recreatePlayer(player, player.queue.current, previousSessionId);
        logger.info(`Recovered player for guild ${player.guildId} after a Lavalink restart`);
      } catch (error) {
        pausedRecoveries.delete(player);
        clearRestart(player);
        logger.warn(`Could not recover player for guild ${player.guildId}: ${errorMessage(error)}`);
      }
    }),
  );
}

export type KeepIdle = (guildId: string) => boolean;

export function recoverPlayersAfterRestart(manager: LavalinkManager, keepIdle: KeepIdle = () => false): void {
  manager.on("trackStart", restorePause);
  manager.nodeManager.on("raw", (node, payload) => {
    const previousSessionId = node.sessionId;
    if (typeof previousSessionId !== "string" || !isFreshSession(node, payload)) return;
    // lavalink-client stores the new sessionId right after emitting raw, in the same tick.
    queueMicrotask(() => void recoverPlayers(manager, node, previousSessionId, keepIdle));
  });
}
