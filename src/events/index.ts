import type { ClientEvents } from "discord.js";

export interface EventDefinition<K extends keyof ClientEvents> {
  name: K;
  once?: boolean;
  execute(...args: ClientEvents[K]): Promise<void> | void;
}

export type EventHandler = { [K in keyof ClientEvents]: EventDefinition<K> }[keyof ClientEvents];

export function defineEvent<K extends keyof ClientEvents>(event: EventDefinition<K>): EventDefinition<K> {
  return event;
}

export const events: readonly EventHandler[] = [];
