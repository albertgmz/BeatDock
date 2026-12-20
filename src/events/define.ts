import type { Client, ClientEvents } from "discord.js";
import type { BotContext } from "../discord/context.ts";
import { logger } from "../logger.ts";

export interface EventDefinition<K extends keyof ClientEvents> {
  name: K;
  once?: boolean;
  execute(ctx: BotContext, ...args: ClientEvents[K]): Promise<void> | void;
}

// The event name is captured in a closure, so wiring the list needs no casts.
export interface EventHandler {
  name: keyof ClientEvents;
  register(client: Client, ctx: BotContext): void;
}

export function defineEvent<K extends keyof ClientEvents>(event: EventDefinition<K>): EventHandler {
  return {
    name: event.name,
    register(client, ctx) {
      const listener = (...args: ClientEvents[K]): void => {
        Promise.resolve()
          .then(() => event.execute(ctx, ...args))
          .catch((error: unknown) => logger.error(`Error in ${event.name} event:`, error));
      };
      if (event.once) client.once(event.name, listener);
      else client.on(event.name, listener);
    },
  };
}
