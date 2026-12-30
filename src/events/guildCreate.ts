import {
  ChannelType,
  EmbedBuilder,
  type Guild,
  PermissionFlagsBits,
  type TextChannel,
} from "discord.js";
import { logger } from "../logger.ts";
import { defineEvent } from "./define.ts";

// The system channel, else the topmost text channel the bot can write to.
function findWelcomeChannel(guild: Guild): TextChannel | undefined {
  const me = guild.members.me;
  if (!me) return undefined;
  const canSend = (channel: TextChannel): boolean => channel.permissionsFor(me).has(PermissionFlagsBits.SendMessages);
  if (guild.systemChannel && canSend(guild.systemChannel)) return guild.systemChannel;
  return guild.channels.cache
    .filter((channel): channel is TextChannel => channel.type === ChannelType.GuildText && canSend(channel))
    .sort((a, b) => a.position - b.position)
    .first();
}

export const guildCreate = defineEvent({
  name: "guildCreate",
  async execute(ctx, guild) {
    const channel = findWelcomeChannel(guild);
    if (!channel) return;
    const { user } = guild.client;
    const embed = new EmbedBuilder()
      .setColor(0x0099ff)
      .setTitle(ctx.t("WELCOME_TITLE", user.username))
      .setDescription(ctx.t("WELCOME_DESCRIPTION", user.username))
      .setThumbnail(user.displayAvatarURL())
      .setFooter({ text: user.username })
      .setTimestamp();
    try {
      await channel.send({ embeds: [embed] });
    } catch (error) {
      logger.warn(`Could not send welcome message in ${guild.name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  },
});
