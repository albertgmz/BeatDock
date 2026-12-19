import type { LavalinkManager, LavalinkNode, Player, Track } from "lavalink-client";
import { logger } from "../logger.ts";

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
function assertPlayerResponse(result: unknown): void {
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

async function recreatePlayer(player: Player, track: Track): Promise<void> {
  if (player.paused) pausedRecoveries.set(player, track);
  const result: unknown = await player.node.updatePlayer({
    guildId: player.guildId,
    noReplace: false,
    playerOptions: {
      track: { encoded: track.encoded, userData: track.userData },
      position: player.lastPosition,
      paused: player.paused,
      volume: player.lavalinkVolume,
      voice: player.voice,
    },
  });
  assertPlayerResponse(result);
  await player.filterManager.applyPlayerFilters();
}

async function recoverPlayers(manager: LavalinkManager, node: LavalinkNode): Promise<void> {
  const players = [...manager.players.values()].filter((player) => player.node.id === node.id);
  await Promise.all(
    players.map(async (player) => {
      const track = player.queue.current;
      if (!track) return;
      try {
        await recreatePlayer(player, track);
        logger.info(`Recovered player for guild ${player.guildId} after a Lavalink restart`);
      } catch (error) {
        pausedRecoveries.delete(player);
        logger.warn(`Could not recover player for guild ${player.guildId}: ${errorMessage(error)}`);
      }
    }),
  );
}

export function recoverPlayersAfterRestart(manager: LavalinkManager): void {
  manager.on("trackStart", restorePause);
  manager.nodeManager.on("raw", (node, payload) => {
    if (!isFreshSession(node, payload)) return;
    // lavalink-client stores the new sessionId right after emitting raw, in the same tick.
    queueMicrotask(() => void recoverPlayers(manager, node));
  });
}
