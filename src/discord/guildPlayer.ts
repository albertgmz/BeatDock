// Player plumbing shared by /play, /search and the search picker: create, search, show, fail.
import type { Channel, MessageFlags } from "discord.js";
import type { Player, SearchResult, TrackRequester } from "lavalink-client";
import type { Config } from "../config.ts";
import type { Lavalink } from "../lavalink/manager.ts";
import { logger } from "../logger.ts";
import { isExpiredInteraction, type Repliable, replyLavalinkError } from "./guards.ts";
import type { PlayerMessages } from "./playerMessage.ts";
import type { Translate } from "./text.ts";

export interface PlayerContext {
  t: Translate;
  config: Pick<Config, "defaultVolume">;
  lavalink: Pick<Lavalink, "manager" | "isAvailable">;
  playerMessages: Pick<PlayerMessages, "has" | "update" | "send">;
  client: { channels: { fetch(id: string): Promise<Channel | null> } };
}

// A cached-guild /play or /search interaction, reduced to what those commands read.
export interface SlashRequest<Edit> extends Repliable {
  guildId: string;
  channelId: string;
  user: { id: string };
  member: { voice: { channelId: string | null } };
  options: { getString(name: string, required: true): string; getBoolean(name: string): boolean | null };
  deferReply(options?: { flags: MessageFlags.Ephemeral }): Promise<unknown>;
  editReply(options: Edit): Promise<unknown>;
}

export interface PlayerPlace {
  guildId: string;
  voiceChannelId: string;
  textChannelId: string;
}

export function createGuildPlayer(ctx: Pick<PlayerContext, "config" | "lavalink">, place: PlayerPlace): Player {
  const { guildId, voiceChannelId, textChannelId } = place;
  return ctx.lavalink.manager.createPlayer({
    guildId,
    voiceChannelId,
    textChannelId,
    selfDeaf: true,
    selfMute: false,
    volume: ctx.config.defaultVolume,
  });
}

// The guild's player, or a new one (not connected yet) in the member's channel.
// undefined: the bot already sits in another voice channel.
export function playerInChannel(ctx: PlayerContext, place: PlayerPlace): { player: Player; created: boolean } | undefined {
  const existing = ctx.lavalink.manager.getPlayer(place.guildId);
  if (!existing) return { player: createGuildPlayer(ctx, place), created: true };
  if (existing.voiceChannelId && existing.voiceChannelId !== place.voiceChannelId) return undefined;
  return { player: existing, created: false };
}

export type TrackSearch = Pick<SearchResult, "loadType" | "tracks" | "playlist">;

// Unresolved tracks (only the client-side Bandcamp search returns them) cannot be queued as they are.
export async function searchTracks(
  player: Pick<Player, "search" | "LavalinkManager">,
  query: string,
  requester: TrackRequester,
): Promise<TrackSearch> {
  const result = await player.search({ query }, requester);
  const isTrack = player.LavalinkManager.utils.isTrack.bind(player.LavalinkManager.utils);
  return { loadType: result.loadType, playlist: result.playlist, tracks: result.tracks.filter(isTrack) };
}

// Refreshes the guild's player message, or posts one in the channel the request came from.
export async function showPlayer(
  ctx: Pick<PlayerContext, "playerMessages" | "client">,
  player: Player,
  channelId: string,
): Promise<void> {
  if (ctx.playerMessages.has(player.guildId)) return ctx.playerMessages.update(player.guildId);
  try {
    const channel = await ctx.client.channels.fetch(channelId);
    if (channel?.isSendable()) await ctx.playerMessages.send(channel, player);
  } catch (error) {
    // The track is queued either way; the reply already said so.
    logger.error("Failed to send the player message:", error);
  }
}

// 2.x error handling for /play and /search: Lavalink failures get a specific message.
export async function withLavalinkErrors(
  interaction: Repliable & { editReply(options: { content: string }): Promise<unknown> },
  ctx: { t: Translate },
  command: string,
  run: () => Promise<void>,
): Promise<void> {
  try {
    await run();
  } catch (error) {
    if (isExpiredInteraction(error)) {
      logger.warn(`Interaction expired for /${command} command`);
      return;
    }
    logger.error(`Error in ${command} command:`, error);
    await replyLavalinkError(interaction, error, ctx);
  }
}
