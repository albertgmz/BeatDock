import { logger } from "../logger.ts";

type Timer = ReturnType<typeof setTimeout>;

function clearMapped(timers: Map<string, Timer>, guildId: string): void {
  clearTimeout(timers.get(guildId));
  timers.delete(guildId);
}

function clearEvery(timers: Map<string, Timer>): void {
  for (const timer of timers.values()) clearTimeout(timer);
  timers.clear();
}

// Per-guild timers: the queue-end teardown and the debounced player-message refresh.
export class PlayerLifecycle {
  readonly #queueEnd = new Map<string, Timer>();
  readonly #updates = new Map<string, Timer>();

  constructor(private readonly updatePlayer: (guildId: string) => Promise<void>) {}

  schedulePlayerUpdate(guildId: string, delayMs = 500): void {
    clearMapped(this.#updates, guildId);
    const timer = setTimeout(() => {
      this.#updates.delete(guildId);
      this.updatePlayer(guildId).catch((error: unknown) => {
        logger.debug("Scheduled player update failed:", error instanceof Error ? error.message : error);
      });
    }, delayMs);
    this.#updates.set(guildId, timer);
  }

  scheduleQueueEnd(guildId: string, delayMs: number, callback: () => void): void {
    clearMapped(this.#queueEnd, guildId);
    const timer = setTimeout(() => {
      this.#queueEnd.delete(guildId);
      callback();
    }, delayMs);
    this.#queueEnd.set(guildId, timer);
  }

  clearQueueEnd(guildId: string): void {
    clearMapped(this.#queueEnd, guildId);
  }

  clearGuild(guildId: string): void {
    clearMapped(this.#queueEnd, guildId);
    clearMapped(this.#updates, guildId);
  }

  clearAll(): void {
    clearEvery(this.#queueEnd);
    clearEvery(this.#updates);
  }
}
