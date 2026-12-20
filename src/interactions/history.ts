// Page buttons of the /history message: `history:<action>:<page>`.
import type { InteractionUpdateOptions } from "discord.js";
import { historyMessage } from "../commands/history.ts";
import type { BotContext } from "../discord/context.ts";
import type { ComponentHandler } from "./index.ts";

export interface HistoryComponentView {
  customId: string;
  guildId: string | null;
  update(options: InteractionUpdateOptions): Promise<unknown>;
}

export async function handleHistoryComponent(interaction: HistoryComponentView, ctx: Pick<BotContext, "history" | "t">): Promise<void> {
  const page = Number.parseInt(interaction.customId.split(":")[2] ?? "", 10);
  if (!interaction.guildId || Number.isNaN(page)) return;
  await interaction.update(historyMessage(ctx.history, interaction.guildId, page, ctx.t));
}

export const historyComponents: readonly ComponentHandler[] = [{ prefix: "history", handle: handleHistoryComponent }];
