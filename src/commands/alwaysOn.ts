// /247: administrator-only 24/7 mode. The bot stays in voice, idle, until it is turned off or kicked.
import { InteractionContextType, PermissionFlagsBits, SlashCommandBuilder } from "discord.js";
import type { Config } from "../config.ts";
import { joinIdle } from "../discord/alwaysOn.ts";
import { type PermissionSubject, type Repliable, replyEphemeral, requireAdmin } from "../discord/guards.ts";
import { botChannel, type BotGuildView, clearEmptyChannelTimer, type EmptyChannelContext, startEmptyChannelTimer } from "../events/voiceStateUpdate.ts";
import type { MessageKey } from "../i18n.ts";
import type { Lavalink } from "../lavalink/manager.ts";
import { isBusy, scheduleIdleDestroy } from "../player/events.ts";
import type { GuildSettingsStore } from "../settings/store.ts";
import type { Command } from "./index.ts";

// A cached-guild /247 interaction, reduced to what the command reads.
export interface AlwaysOnRequest extends Repliable, Pick<PermissionSubject, "memberPermissions"> {
  guildId: string;
  channelId: string;
  member: { voice: { channelId: string | null } };
  options: { getBoolean(name: string, required: true): boolean };
  guild: BotGuildView;
}

export type AlwaysOnContext = EmptyChannelContext & {
  config: Pick<Config, "defaultVolume" | "queueEmptyDestroyMs" | "emptyChannelDestroyMs">;
  lavalink: Pick<Lavalink, "manager" | "isAvailable">;
  settings: GuildSettingsStore;
};

async function enable(interaction: AlwaysOnRequest, ctx: AlwaysOnContext): Promise<MessageKey> {
  const { guildId } = interaction;
  const player = ctx.lavalink.manager.getPlayer(guildId);
  if (player?.voiceChannelId) {
    ctx.settings.setAlwaysOn(guildId, true, { voiceChannelId: player.voiceChannelId, textChannelId: player.textChannelId });
    // Only the leaves: a pending autoplay grace still has to finish the ended queue.
    ctx.lifecycle.clearIdleDestroy(guildId);
    clearEmptyChannelTimer(guildId);
    return "ALWAYS_ON_ENABLED";
  }
  const voiceChannelId = interaction.member.voice.channelId;
  if (!voiceChannelId || !ctx.lavalink.isAvailable()) {
    ctx.settings.setAlwaysOn(guildId, true);
    return "ALWAYS_ON_ENABLED_LATER";
  }
  const place = { guildId, voiceChannelId, textChannelId: interaction.channelId };
  ctx.settings.setAlwaysOn(guildId, true, place);
  await joinIdle(ctx, place);
  return "ALWAYS_ON_ENABLED";
}

// Re-arms the leave timers 24/7 held off; each one checks again when it fires.
function disable(interaction: AlwaysOnRequest, ctx: AlwaysOnContext): MessageKey {
  const { guildId } = interaction;
  ctx.settings.setAlwaysOn(guildId, false);
  const player = ctx.lavalink.manager.getPlayer(guildId);
  if (!player) return "ALWAYS_ON_DISABLED";
  // A playing queue schedules the leave when it ends, and so does a pending autoplay grace that finds nothing.
  if (!isBusy(player) && !ctx.lifecycle.hasQueueEnd(guildId)) {
    const isAlwaysOn = (id: string): boolean => ctx.settings.get(id).alwaysOn;
    scheduleIdleDestroy({ lifecycle: ctx.lifecycle, isAlwaysOn }, ctx.lavalink.manager, guildId, ctx.config.queueEmptyDestroyMs);
  }
  if (botChannel(interaction.guild)?.humans === 0) startEmptyChannelTimer(ctx, guildId);
  return "ALWAYS_ON_DISABLED";
}

export async function setAlwaysOnMode(interaction: AlwaysOnRequest, ctx: AlwaysOnContext): Promise<void> {
  if (!(await requireAdmin(interaction, ctx.t))) return;
  const key = interaction.options.getBoolean("enabled", true) ? await enable(interaction, ctx) : disable(interaction, ctx);
  await replyEphemeral(interaction, ctx.t(key));
}

export const alwaysOnCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("247")
    .setDescription("Keeps the bot in its voice channel 24/7 (administrators only).")
    .setContexts(InteractionContextType.Guild)
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addBooleanOption((option) => option.setName("enabled").setDescription("Turn 24/7 mode on or off.").setRequired(true)),
  async execute(interaction, ctx) {
    if (!interaction.inCachedGuild()) return;
    await setAlwaysOnMode(interaction, ctx);
  },
};
