import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, InteractionContextType, MessageFlags, SlashCommandBuilder } from "discord.js";
import { inviteUrl } from "../discord/invite.ts";
import type { Command } from "./index.ts";

export const inviteCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("invite")
    .setDescription("Get a link to invite the bot to your server.")
    .setContexts(InteractionContextType.Guild),
  async execute(interaction, { t }) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const { user } = interaction.client;
    const embed = new EmbedBuilder()
      .setColor(0x0099ff)
      .setTitle(t("INVITE_TITLE", user.username))
      .setDescription(t("INVITE_DESCRIPTION", user.username))
      .setThumbnail(user.displayAvatarURL());
    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setLabel(t("INVITE_BUTTON")).setStyle(ButtonStyle.Link).setURL(inviteUrl(user.id)),
    );
    await interaction.editReply({ embeds: [embed], components: [row] });
  },
};
