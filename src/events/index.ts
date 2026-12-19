import type { Client } from "discord.js";
import type { BotContext } from "../discord/context.ts";
import type { EventHandler } from "./define.ts";
import { guildCreate } from "./guildCreate.ts";
import { guildDelete } from "./guildDelete.ts";
import { interactionCreate } from "./interactionCreate.ts";
import { ready } from "./ready.ts";
import { voiceStateUpdate } from "./voiceStateUpdate.ts";

export const events: readonly EventHandler[] = [ready, guildCreate, guildDelete, voiceStateUpdate, interactionCreate];

export function registerEvents(client: Client, ctx: BotContext, handlers: readonly EventHandler[] = events): void {
  for (const handler of handlers) handler.register(client, ctx);
}
