import { InteractionContextType, MessageFlags, SlashCommandBuilder } from "discord.js";
import { requirePlayer } from "../discord/guards.ts";
import { buildFilterResponse } from "../interactions/filter.ts";
import type { Command } from "./index.ts";

export const filterCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("filter")
    .setDescription("Apply audio effects and EQ presets to the music.")
    .setContexts(InteractionContextType.Guild),
  async execute(interaction, ctx) {
    const player = await requirePlayer(interaction, ctx);
    if (!player) return;
    await interaction.reply({ ...buildFilterResponse(player, 1, ctx.t), flags: MessageFlags.Ephemeral });
  },
};
