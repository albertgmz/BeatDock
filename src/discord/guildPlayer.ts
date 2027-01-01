// Player plumbing shared by /play, /search and the search picker: create, search, show, fail.
import type { Channel, MessageFlags } from "discord.js";
import { DefaultSources, type Player, type SearchPlatform, type SearchQuery, type SearchResult, type Track, type TrackRequester } from "lavalink-client";
import type { Config } from "../config.ts";
import type { Lavalink } from "../lavalink/manager.ts";
import { logger } from "../logger.ts";
import { finishWithin } from "../runtime.ts";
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

// "deezer: song" asks for a source by name; lavalink-client reads the same prefixes.
export function hasSourcePrefix(query: string): boolean {
  const lower = query.toLowerCase();
  return Object.keys(DefaultSources).some((source) => lower.startsWith(`${source}:`));
}

type Searcher = Pick<Player, "search" | "LavalinkManager">;

// Unresolved tracks (only the client-side Bandcamp search returns them) cannot be queued as they are.
async function searchOn(player: Searcher, query: SearchQuery, requester: TrackRequester): Promise<TrackSearch> {
  const result = await player.search(query, requester);
  const isTrack = player.LavalinkManager.utils.isTrack.bind(player.LavalinkManager.utils);
  return { loadType: result.loadType, playlist: result.playlist, tracks: result.tracks.filter(isTrack) };
}

// Asked in turn when the default platform has nothing for a song name.
const FALLBACKS: readonly SearchPlatform[] = ["ytmsearch", "scsearch"];

export async function searchTracks(player: Searcher, query: string, requester: TrackRequester): Promise<TrackSearch> {
  const first = await searchOn(player, { query }, requester);
  // A link, or a source chosen by name, means that one and no other.
  if (first.tracks.length > 0 || query.includes("://") || hasSourcePrefix(query)) return first;
  const usual = player.LavalinkManager.options.playerOptions?.defaultSearchPlatform;
  for (const source of FALLBACKS.filter((platform) => platform !== DefaultSources[usual ?? "ytsearch"])) {
    try {
      const found = await searchOn(player, { query, source }, requester);
      if (found.tracks.length > 0) return found;
    } catch (error) {
      logger.debug(`Could not search on ${source}:`, error);
    }
  }
  return first;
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
    if (error instanceof TooManyRequests) {
      await interaction.editReply({ content: ctx.t("TOO_MANY_REQUESTS") });
      return;
    }
    logger.error(`Error in ${command} command:`, error);
    await replyLavalinkError(interaction, error, ctx);
  }
}

const lines = new Map<string, Promise<unknown>>();

// Requests of a server run one after another: songs queue in the order asked, and a request that finds nothing cannot
// take the player away from the next one.
export function inTurn<T>(guildId: string, run: () => Promise<T>): Promise<T> {
  const turn = (lines.get(guildId) ?? Promise.resolve()).then(run);
  const settled: Promise<void> = turn.then(
    () => forget(guildId, settled),
    () => forget(guildId, settled),
  );
  lines.set(guildId, settled);
  return turn;
}

function forget(guildId: string, last: Promise<void>): void {
  if (lines.get(guildId) === last) lines.delete(guildId);
}

const MAX_WAITING = 3;
const waiting = new Map<string, number>();

class TooManyRequests extends Error {}

// inTurn for a search somebody asked for: one person cannot fill the line and keep the others waiting.
async function inTurnFor<T>(guildId: string, { id }: { id: string }, run: () => Promise<T>): Promise<T> {
  const key = `${guildId}:${id}`;
  const count = waiting.get(key) ?? 0;
  if (count >= MAX_WAITING) throw new TooManyRequests();
  waiting.set(key, count + 1);
  try {
    return await inTurn(guildId, run);
  } finally {
    const left = (waiting.get(key) ?? 1) - 1;
    if (left > 0) waiting.set(key, left);
    else waiting.delete(key);
  }
}

// Leaving takes about a second at most; this only covers a Lavalink that never confirms.
const LEAVE_TIMEOUT_MS = 3000;
const isLeaving = (player: Player): boolean => player.getData("internal_destroystatus") === true;

// A player that is being destroyed is still the guild's player for a moment, and takes songs it will never play.
export async function playerSettled({ lavalink: { manager } }: Pick<PlayerContext, "lavalink">, guildId: string): Promise<void> {
  const leaving = manager.getPlayer(guildId);
  if (!leaving || !isLeaving(leaving)) return;
  const { promise, resolve } = Promise.withResolvers<void>();
  const onDestroy = (player: Player): void => {
    if (player === leaving) resolve();
  };
  manager.on("playerDestroy", onDestroy);
  await finishWithin(promise, LEAVE_TIMEOUT_MS);
  manager.off("playerDestroy", onDestroy);
}

type Target = NonNullable<ReturnType<typeof playerInChannel>>;

async function livePlayer(ctx: PlayerContext, place: PlayerPlace): Promise<Target | undefined> {
  await playerSettled(ctx, place.guildId);
  return playerInChannel(ctx, place);
}

// A player made for a request that queued nothing does not stay.
async function dropUnused({ player, created }: Target): Promise<void> {
  if (!created || player.queue.current || player.queue.tracks.length > 0) return;
  await player.destroy().catch((error: unknown) => logger.debug("Could not drop an unused player:", error));
}

export interface SongRequest {
  place: PlayerPlace;
  query: string;
  requester: { id: string };
}

// The songs for a picker, without joining voice. Undefined: the bot sits in another voice channel.
export function findSongs(ctx: PlayerContext, { place, query, requester }: SongRequest): Promise<Track[] | undefined> {
  return inTurnFor(place.guildId, requester, async () => {
    const target = await livePlayer(ctx, place);
    if (!target) return undefined;
    let tracks: Track[] = [];
    try {
      ({ tracks } = await searchTracks(target.player, query, requester));
      return tracks;
    } finally {
      // With results the player stays for the pick.
      if (tracks.length === 0) await dropUnused(target);
    }
  });
}

// The player may have been stopped during the search: the song then goes to a new one.
function stillThere(ctx: PlayerContext, place: PlayerPlace, target: Target): Target | Promise<Target | undefined> {
  const { player } = target;
  return !isLeaving(player) && ctx.lavalink.manager.getPlayer(place.guildId) === player ? target : livePlayer(ctx, place);
}

// Searches, joins and hands both to `use`. Undefined: the bot sits in another voice channel.
export function requestSongs<T>(
  ctx: PlayerContext,
  { place, query, requester }: SongRequest,
  use: (player: Player, found: TrackSearch) => Promise<T>,
): Promise<T | undefined> {
  return inTurnFor(place.guildId, requester, async () => {
    let target = await livePlayer(ctx, place);
    if (!target) return undefined;
    try {
      const found = await searchTracks(target.player, query, requester);
      const current = await stillThere(ctx, place, target);
      if (!current) return undefined;
      target = current;
      // Only joins once there is something to play.
      if (found.tracks.length > 0 && !target.player.connected) await target.player.connect();
      return await use(target.player, found);
    } finally {
      await dropUnused(target);
    }
  });
}
