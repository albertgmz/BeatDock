// Counts failures instead of matching error strings, so it survives the next unseen platform error.
export const CONSECUTIVE_FAILURE_LIMIT = 3;

interface Streak {
  consecutive: number;
  notified: boolean;
}

export class FailureTracker {
  readonly #streaks = new Map<string, Streak>();

  recordFailure(guildId: string): { consecutive: number; shouldNotify: boolean } {
    const streak = this.#streaks.get(guildId) ?? { consecutive: 0, notified: false };
    streak.consecutive += 1;
    const shouldNotify = streak.consecutive >= CONSECUTIVE_FAILURE_LIMIT && !streak.notified;
    if (shouldNotify) streak.notified = true;
    this.#streaks.set(guildId, streak);
    return { consecutive: streak.consecutive, shouldNotify };
  }

  // A track that played to the end proves the pipeline works.
  recordSuccess(guildId: string): void {
    this.#streaks.delete(guildId);
  }

  hasNotified(guildId: string): boolean {
    return this.#streaks.get(guildId)?.notified === true;
  }

  clearGuild(guildId: string): void {
    this.#streaks.delete(guildId);
  }
}

// The library routes a queue's last track to queueEnd without trackEnd, so only the payload is reliable.
export function endedOnFailure(payload: { type?: string; reason?: string } | undefined): boolean {
  return payload?.reason === "loadFailed" || payload?.type === "TrackStuckEvent";
}
