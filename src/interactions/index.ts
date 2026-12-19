import type { ButtonInteraction, StringSelectMenuInteraction } from "discord.js";
import type { BotContext } from "../discord/context.ts";
import { filterComponents } from "./filter.ts";
import { historyComponents } from "./history.ts";
import { playerComponents } from "./player.ts";
import { queueComponents } from "./queue.ts";
import { searchComponents } from "./search.ts";

export type ComponentInteraction = ButtonInteraction | StringSelectMenuInteraction;

// Gets every button and string select menu whose customId is `${prefix}:...`.
export interface ComponentHandler {
  prefix: string;
  handle(interaction: ComponentInteraction, ctx: BotContext): Promise<void>;
}

export const components: readonly ComponentHandler[] = [
  ...playerComponents,
  ...queueComponents,
  ...searchComponents,
  ...filterComponents,
  ...historyComponents,
];
