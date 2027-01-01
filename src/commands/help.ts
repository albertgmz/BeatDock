// /help: every command in one private embed, grouped by what it is for.
import { EmbedBuilder, MessageFlags, SlashCommandBuilder } from "discord.js";
import type { Translate } from "../discord/text.ts";
import type { Command } from "./index.ts";

const GROUPS = ["HELP_PLAY", "HELP_QUEUE", "HELP_SOUND", "HELP_SERVER"] as const;

export function buildHelpEmbed(t: Translate, bot: { name: string; avatarUrl: string }): EmbedBuilder {
  return new EmbedBuilder()
    .setColor(0x0099ff)
    .setTitle(t("HELP_TITLE", bot.name))
    .setDescription([t("HELP_INTRO"), ...GROUPS.map((group) => t(group))].join("\n\n"))
    .setThumbnail(bot.avatarUrl);
}

export const helpCommand: Command = {
  data: new SlashCommandBuilder().setName("help").setDescription("Shows what the bot can do."),
  async execute(interaction, { t }) {
    const { user } = interaction.client;
    const embed = buildHelpEmbed(t, { name: user.username, avatarUrl: user.displayAvatarURL() });
    await interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
  },
};
