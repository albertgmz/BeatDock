import { platform } from "node:os";
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, InteractionContextType, MessageFlags, SlashCommandBuilder } from "discord.js";
import pkg from "../../package.json";
import type { Translate } from "../discord/text.ts";
import type { Command } from "./index.ts";

const REPO_URL = "https://github.com/albertgmz/BeatDock";

export function formatUptime(ms: number): string {
  const totalSeconds = Math.floor(ms / 1000);
  const units: [number, string][] = [
    [Math.floor(totalSeconds / 86400), "d"],
    [Math.floor((totalSeconds % 86400) / 3600), "h"],
    [Math.floor((totalSeconds % 3600) / 60), "m"],
  ];
  const shown = units.filter(([value]) => value > 0).map(([value, unit]) => `${value}${unit}`);
  return [...shown, `${totalSeconds % 60}s`].join(" ");
}

export interface AboutStats {
  botName: string;
  version: string;
  servers: number;
  activePlayers: number;
  // -1 until the first heartbeat is acknowledged.
  pingMs: number;
  uptimeMs: number;
  runtime: string;
  platform: string;
  avatarUrl: string;
}

export function buildAboutEmbed(stats: AboutStats, t: Translate): EmbedBuilder {
  const ping = stats.pingMs === -1 ? "Pinging..." : `${Math.round(stats.pingMs)}ms`;
  return new EmbedBuilder()
    .setColor(0x0099ff)
    .setTitle(t("ABOUT_TITLE", stats.botName))
    .setDescription(t("ABOUT_DESCRIPTION", stats.botName))
    .setThumbnail(stats.avatarUrl)
    .addFields(
      {
        name: "📊 General",
        value: `**Version:** \`v${stats.version}\`\n**Servers:** \`${stats.servers}\`\n**Active Players:** \`${stats.activePlayers}\``,
        inline: true,
      },
      { name: "📈 Latency", value: `**API:** \`${ping}\``, inline: true },
      {
        name: "⚙️ System",
        value: `**Uptime:** \`${formatUptime(stats.uptimeMs)}\`\n**Bun:** \`v${stats.runtime}\`\n**Platform:** \`${stats.platform}\``,
        inline: false,
      },
    )
    .setFooter({ text: `${stats.botName} - High-Quality Music Experience` })
    .setTimestamp();
}

function linkButton(label: string, url: string, emoji: string): ButtonBuilder {
  return new ButtonBuilder().setLabel(label).setStyle(ButtonStyle.Link).setURL(url).setEmoji(emoji);
}

export const aboutCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("about")
    .setDescription("Displays detailed information about the bot.")
    .setContexts(InteractionContextType.Guild),
  async execute(interaction, ctx) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const { client } = interaction;
    const stats: AboutStats = {
      botName: client.user.username,
      version: pkg.version,
      servers: client.guilds.cache.size,
      activePlayers: ctx.state.activeCount,
      pingMs: client.ws.ping,
      uptimeMs: client.uptime,
      runtime: Bun.version,
      platform: platform(),
      avatarUrl: client.user.displayAvatarURL(),
    };
    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      linkButton("GitHub Repository", REPO_URL, "⭐"),
      linkButton("Report an Issue", `${REPO_URL}/issues`, "🐛"),
    );
    await interaction.editReply({ embeds: [buildAboutEmbed(stats, ctx.t)], components: ctx.config.hideProjectLinks ? [] : [row] });
  },
};
