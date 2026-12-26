// Lavalink drops a track nobody has taken audio from for a minute, and lavalink-client then plays the next one. A bot
// alone in its channel sends no audio, so its queue would run out unheard: the track is kept, and played again when needed.
// Being alone is not checked: the drop can arrive just after someone joins, before the first audio.
import type { LavalinkManager, Player } from "lavalink-client";
import { assertPlayerResponse } from "../lavalink/recovery.ts";
import { clearRestart, markRestart } from "./events.ts";

const HELD_KEY = "heldTrack";

export interface TrackPoint {
  encoded: string;
  position: number;
}

interface TrackEnd {
  guildId: string;
  reason: string;
}

function isCleanup(payload: unknown): payload is TrackEnd {
  if (typeof payload !== "object" || payload === null) return false;
  const { type, reason, guildId } = payload as Record<string, unknown>;
  return type === "TrackEndEvent" && reason === "cleanup" && typeof guildId === "string";
}

export function holdTracks(manager: LavalinkManager): void {
  manager.nodeManager.on("raw", (_node, payload: unknown) => {
    if (!isCleanup(payload)) return;
    const player = manager.getPlayer(payload.guildId);
    const encoded = player?.queue.current?.encoded;
    if (!player || !encoded) return;
    player.setData(HELD_KEY, { encoded, position: player.lastPosition } satisfies TrackPoint);
    // Stops the clock lavalink-client adds to the last position.
    player.lastPositionChange = null;
    // lavalink-client handles this same object next, and leaves the queue alone for a replaced track.
    payload.reason = "replaced";
  });
  manager.on("trackStart", (player) => player.deleteData(HELD_KEY));
}

// Lavalink has no track to move while it is held: the new point waits with it. False when nothing is held.
export function moveHeldTrack(player: Player, position: number): boolean {
  const held = player.getData<TrackPoint | undefined>(HELD_KEY);
  if (!held) return false;
  player.setData(HELD_KEY, { ...held, position });
  player.lastPosition = position;
  return true;
}

// Starts the player's current track again without counting it as played twice.
export async function replayTrack(player: Player, { encoded, position }: TrackPoint): Promise<void> {
  markRestart(player, encoded);
  try {
    const result: unknown = await player.node.updatePlayer({
      guildId: player.guildId,
      noReplace: false,
      playerOptions: { track: { encoded, userData: player.queue.current?.userData }, position },
    });
    assertPlayerResponse(result);
  } catch (error) {
    clearRestart(player);
    throw error;
  }
}

// Gives a held track back to Lavalink, which reports no end for a track it does not have: without it a skip does nothing.
export async function wakeTrack(player: Player): Promise<void> {
  const held = player.getData<TrackPoint | undefined>(HELD_KEY);
  if (!held) return;
  player.deleteData(HELD_KEY);
  try {
    await replayTrack(player, held);
  } catch (error) {
    player.setData(HELD_KEY, held);
    throw error;
  }
}
