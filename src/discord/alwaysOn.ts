// 24/7 mode's voice plumbing: join and stay idle, rejoin after a restart, follow the bot when it is moved.
import type { Client } from "discord.js";
import { DestroyReasons, type Player } from "lavalink-client";
import type { Lavalink } from "../lavalink/manager.ts";
import { logger } from "../logger.ts";
import type { GuildSettingsStore } from "../settings/store.ts";
import { createGuildPlayer, type PlayerContext, type PlayerPlace } from "./guildPlayer.ts";

type JoinContext = Pick<PlayerContext, "config" | "lavalink">;

// Connects a new player and leaves it idle: nothing is queued.
export async function joinIdle(ctx: JoinContext, place: PlayerPlace): Promise<Player> {
  const player = createGuildPlayer(ctx, place);
  await player.connect();
  return player;
}

export function joinableVoiceChannel(client: Client, channelId: string): boolean {
  const channel = client.channels.cache.get(channelId);
  return channel?.isVoiceBased() === true && channel.joinable;
}

type RejoinContext = JoinContext & { settings: Pick<GuildSettingsStore, "get"> };

// The bot's voice channel in a guild, as Discord last reported it.
interface VoiceStates {
  guilds: { cache: { get(guildId: string): { members: { me: { voice: { channelId: string | null } } | null } } | undefined } };
}

// Guilds waiting for Discord to report the bot's leave before rejoining.
const pendingRejoins = new Set<string>();

async function rejoinIdle(ctx: RejoinContext, guildId: string): Promise<void> {
  const { alwaysOn, voiceChannelId, textChannelId } = ctx.settings.get(guildId);
  if (!alwaysOn || !voiceChannelId || !textChannelId) return;
  try {
    await joinIdle(ctx, { guildId, voiceChannelId, textChannelId });
  } catch (error) {
    logger.warn(`24/7: could not rejoin voice in guild ${guildId}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

const ERROR_DESTROYS = new Set<unknown>([DestroyReasons.TrackErrorMaxTracksErroredPerTime, DestroyReasons.TrackStuckMaxTracksErroredPerTime]);

// lavalink-client destroys a player after too many track errors or stuck tracks in a short time (maxErrorsPerTime); a 24/7 guild
// rejoins idle. The destroy leaves voice, and the bot's leave tears the guild down, so the rejoin waits for that leave.
export function rejoinAfterErrorDestroy(ctx: RejoinContext & { client: VoiceStates }): void {
  ctx.lavalink.manager.on("playerDestroy", (player, reason) => {
    const { guildId } = player;
    if (!ERROR_DESTROYS.has(reason) || !ctx.settings.get(guildId).alwaysOn) return;
    if (ctx.client.guilds.cache.get(guildId)?.members.me?.voice.channelId) pendingRejoins.add(guildId);
    else void rejoinIdle(ctx, guildId);
  });
}

// After the teardown of the bot's own leave.
export function rejoinIfPending(ctx: RejoinContext, guildId: string): void {
  if (pendingRejoins.delete(guildId)) void rejoinIdle(ctx, guildId);
}

// On startup. A guild whose channel is gone or cannot be joined is skipped; its setting stays.
export async function rejoinAlwaysOn(
  ctx: JoinContext & { settings: Pick<GuildSettingsStore, "listAlwaysOn"> },
  canJoin: (voiceChannelId: string) => boolean,
): Promise<void> {
  for (const { guildId, voiceChannelId, textChannelId } of ctx.settings.listAlwaysOn()) {
    if (!voiceChannelId || !textChannelId || !canJoin(voiceChannelId)) {
      logger.debug(`24/7: not rejoining guild ${guildId}: its voice channel is unknown, gone or cannot be joined`);
      continue;
    }
    try {
      await joinIdle(ctx, { guildId, voiceChannelId, textChannelId });
    } catch (error) {
      logger.warn(`24/7: could not rejoin voice in guild ${guildId}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

// The bot joined or was moved: a 24/7 guild rejoins there after a restart.
export function rememberChannels(
  ctx: { settings: Pick<GuildSettingsStore, "get" | "setChannels">; lavalink: Pick<Lavalink, "manager"> },
  guildId: string,
  voiceChannelId: string,
): void {
  const settings = ctx.settings.get(guildId);
  if (!settings.alwaysOn) return;
  const textChannelId = ctx.lavalink.manager.getPlayer(guildId)?.textChannelId ?? settings.textChannelId;
  ctx.settings.setChannels(guildId, voiceChannelId, textChannelId);
}
