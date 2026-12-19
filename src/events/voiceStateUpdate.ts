import type { VoiceState } from "discord.js";
import type { BotContext } from "../discord/context.ts";
import { teardownGuild } from "../discord/teardown.ts";
import { defineEvent } from "./define.ts";

export type VoiceAction = "teardown" | "startEmptyTimer" | "cancelEmptyTimer" | "none";

interface VoiceChange {
  userId: string;
  oldChannelId: string | null;
  newChannelId: string | null;
}

interface BotVoice {
  id: string;
  channelId: string | null;
  // Non-bot members in the bot's channel.
  humans: number;
}

export function voiceAction(change: VoiceChange, bot: BotVoice): VoiceAction {
  if (change.userId === bot.id) return change.oldChannelId && !change.newChannelId ? "teardown" : "none";
  if (!bot.channelId) return "none";
  if (change.oldChannelId !== bot.channelId && change.newChannelId !== bot.channelId) return "none";
  return bot.humans === 0 ? "startEmptyTimer" : "cancelEmptyTimer";
}

const emptyChannelTimers = new Map<string, ReturnType<typeof setTimeout>>();

export function clearEmptyChannelTimer(guildId: string): void {
  clearTimeout(emptyChannelTimers.get(guildId));
  emptyChannelTimers.delete(guildId);
}

async function leaveEmptyChannel(ctx: BotContext, guildId: string): Promise<void> {
  emptyChannelTimers.delete(guildId);
  if (ctx.playerMessages.has(guildId)) await ctx.playerMessages.sendToPlayerChannel(guildId, ctx.t("LEFT_EMPTY"));
  teardownGuild(ctx, guildId);
}

function startEmptyChannelTimer(ctx: BotContext, guildId: string): void {
  if (emptyChannelTimers.has(guildId)) return;
  const timer = setTimeout(() => void leaveEmptyChannel(ctx, guildId), ctx.config.emptyChannelDestroyMs);
  emptyChannelTimers.set(guildId, timer);
}

function botVoice(botId: string, state: VoiceState): BotVoice {
  const channel = state.guild.members.me?.voice.channel ?? null;
  return { id: botId, channelId: channel?.id ?? null, humans: channel?.members.filter((member) => !member.user.bot).size ?? 0 };
}

const RUN: Record<VoiceAction, (ctx: BotContext, guildId: string) => void> = {
  teardown: (ctx, guildId) => {
    teardownGuild(ctx, guildId);
    clearEmptyChannelTimer(guildId);
  },
  startEmptyTimer: startEmptyChannelTimer,
  cancelEmptyTimer: (_ctx, guildId) => clearEmptyChannelTimer(guildId),
  none: () => {},
};

export const voiceStateUpdate = defineEvent({
  name: "voiceStateUpdate",
  execute(ctx, oldState, newState) {
    const botId = ctx.client.user?.id;
    if (!botId) return;
    const change = { userId: oldState.id, oldChannelId: oldState.channelId, newChannelId: newState.channelId };
    RUN[voiceAction(change, botVoice(botId, oldState))](ctx, oldState.guild.id);
  },
});
