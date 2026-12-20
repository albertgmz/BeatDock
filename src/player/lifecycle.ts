import { logger } from "../logger.ts";

type Timer = ReturnType<typeof setTimeout>;

function clearMapped(timers: Map<string, Timer>, guildId: string): void {
  clearTimeout(timers.get(guildId));
  timers.delete(guildId);
}

function scheduleMapped(timers: Map<string, Timer>, guildId: string, delayMs: number, callback: () => void): void {
  clearMapped(timers, guildId);
  const timer = setTimeout(() => {
    timers.delete(guildId);
    callback();
  }, delayMs);
  timers.set(guildId, timer);
}

function clearEvery(timers: Map<string, Timer>): void {
  for (const timer of timers.values()) clearTimeout(timer);
  timers.clear();
}

// Per-guild timers: the queue-end teardown, the debounced player-message refresh and the idle leave.
// The idle leave has its own slot so clearGuild, which every cleanup runs, leaves it pending.
export class PlayerLifecycle {
  readonly #queueEnd = new Map<string, Timer>();
  readonly #updates = new Map<string, Timer>();
  readonly #idleDestroy = new Map<string, Timer>();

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
    scheduleMapped(this.#queueEnd, guildId, delayMs, callback);
  }

  clearQueueEnd(guildId: string): void {
    clearMapped(this.#queueEnd, guildId);
  }

  hasQueueEnd(guildId: string): boolean {
    return this.#queueEnd.has(guildId);
  }

  scheduleIdleDestroy(guildId: string, delayMs: number, callback: () => void): void {
    scheduleMapped(this.#idleDestroy, guildId, delayMs, callback);
  }

  clearIdleDestroy(guildId: string): void {
    clearMapped(this.#idleDestroy, guildId);
  }

  hasIdleDestroy(guildId: string): boolean {
    return this.#idleDestroy.has(guildId);
  }

  clearGuild(guildId: string): void {
    clearMapped(this.#queueEnd, guildId);
    clearMapped(this.#updates, guildId);
  }

  clearAll(): void {
    clearEvery(this.#queueEnd);
    clearEvery(this.#updates);
    clearEvery(this.#idleDestroy);
  }
}
