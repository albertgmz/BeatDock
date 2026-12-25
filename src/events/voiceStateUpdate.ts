import type { VoiceState } from "discord.js";
import type { Config } from "../config.ts";
import { rejoinIfPending, rememberChannels } from "../discord/alwaysOn.ts";
import type { BotContext } from "../discord/context.ts";
import type { PlayerMessages } from "../discord/playerMessage.ts";
import { type TeardownContext, teardownGuild } from "../discord/teardown.ts";
import type { GuildSettingsStore } from "../settings/store.ts";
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

export function hasEmptyChannelTimer(guildId: string): boolean {
  return emptyChannelTimers.has(guildId);
}

export function clearEmptyChannelTimer(guildId: string): void {
  clearTimeout(emptyChannelTimers.get(guildId));
  emptyChannelTimers.delete(guildId);
}

export type EmptyChannelContext = TeardownContext & {
  config: Pick<Config, "emptyChannelDestroyMs">;
  settings: Pick<GuildSettingsStore, "get">;
  playerMessages: Pick<PlayerMessages, "has" | "sendToPlayerChannel" | "delete">;
};

// 24/7 is checked when the timer starts and again when it fires.
async function leaveEmptyChannel(ctx: EmptyChannelContext, guildId: string): Promise<void> {
  emptyChannelTimers.delete(guildId);
  if (ctx.settings.get(guildId).alwaysOn) return;
  if (ctx.playerMessages.has(guildId)) await ctx.playerMessages.sendToPlayerChannel(guildId, ctx.t("LEFT_EMPTY"));
  teardownGuild(ctx, guildId);
}

export function startEmptyChannelTimer(ctx: EmptyChannelContext, guildId: string): void {
  if (emptyChannelTimers.has(guildId) || ctx.settings.get(guildId).alwaysOn) return;
  const timer = setTimeout(() => void leaveEmptyChannel(ctx, guildId), ctx.config.emptyChannelDestroyMs);
  emptyChannelTimers.set(guildId, timer);
}

interface VoiceMembers {
  filter(predicate: (member: { user: { bot: boolean } }) => boolean): { size: number };
}

// What botChannel reads from a guild.
export interface BotGuildView {
  members: { me: { voice: { channel: { id: string; members: VoiceMembers } | null } } | null };
}

// The bot's voice channel and the humans in it; null when the bot is not in voice.
export function botChannel(guild: BotGuildView): { id: string; humans: number } | null {
  const channel = guild.members.me?.voice.channel;
  return channel ? { id: channel.id, humans: channel.members.filter((member) => !member.user.bot).size } : null;
}

// Discord gives a bot that is alone in a channel no voice encryption key, and Lavalink holds the track until it has one.
export function isAlone(channel: { members: ReadonlyMap<string, unknown> } | null | undefined, botId: string | undefined): boolean {
  return !!channel && [...channel.members.keys()].every((id) => id === botId);
}

function botVoice(botId: string, state: VoiceState): BotVoice {
  const channel = botChannel(state.guild);
  return { id: botId, channelId: channel?.id ?? null, humans: channel?.humans ?? 0 };
}

const RUN: Record<VoiceAction, (ctx: BotContext, guildId: string) => void> = {
  teardown: (ctx, guildId) => {
    teardownGuild(ctx, guildId);
    clearEmptyChannelTimer(guildId);
    rejoinIfPending(ctx, guildId);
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
    if (change.userId === botId && change.newChannelId) rememberChannels(ctx, oldState.guild.id, change.newChannelId);
    RUN[voiceAction(change, botVoice(botId, oldState))](ctx, oldState.guild.id);
  },
});
