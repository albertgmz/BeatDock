// The per-guild player message: embed + control buttons, and the channel it lives in.
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  type Client,
  EmbedBuilder,
  type Message,
  type SendableChannels,
} from "discord.js";
import type { LavalinkManager, Player, RepeatMode, Track } from "lavalink-client";
import { logger } from "../logger.ts";
import type { PlayerState } from "../player/state.ts";
import { escapeTruncated, formatDuration, markdownLink, safeLinkUrl, type Translate, truncateText } from "./text.ts";

const EMBED_TITLE_LIMIT = 256;
const EMBED_FIELD_VALUE_LIMIT = 1024;
const EMBED_FOOTER_LIMIT = 2048;
const COLOR = 0x0099ff;

export interface PlayerView {
  volume: number;
  paused: boolean;
  repeatMode: RepeatMode;
  queue: { tracks: readonly unknown[] };
}

interface Location {
  messageId: string;
  channelId: string;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// lavalink-client stores whatever was passed as requester; we pass the Discord user.
export function requesterId(requester: unknown): string | undefined {
  if (typeof requester !== "object" || requester === null || !("id" in requester)) return undefined;
  const { id } = requester;
  return typeof id === "string" && /^\d+$/.test(id) ? id : undefined;
}

function requesterField(track: Track, t: Translate): { name: string; value: string; inline: true }[] {
  const name = t("PLAYER_REQUESTED_BY");
  if (track.userData?.autoplay) return [{ name, value: t("AUTOPLAY_REQUESTER"), inline: true }];
  const id = requesterId(track.requester);
  return id ? [{ name, value: `<@${id}>`, inline: true }] : [];
}

function footerText(player: PlayerView, t: Translate, autoplay: boolean): string {
  let text = t("PLAYER_VOLUME", player.volume);
  if (player.repeatMode === "track") text += ` | 🔂 ${t("LOOP_STATUS_TRACK")}`;
  if (player.repeatMode === "queue") text += ` | 🔁 ${t("LOOP_STATUS_QUEUE")}`;
  if (autoplay) text += ` | 📻 ${t("AUTOPLAY_STATUS")}`;
  return truncateText(text, EMBED_FOOTER_LIMIT);
}

export function buildPlayerEmbed(player: PlayerView, track: Track, { t, autoplay }: { t: Translate; autoplay: boolean }): EmbedBuilder {
  const title = truncateText(track.info.title || t("UNKNOWN_TITLE"), EMBED_TITLE_LIMIT);
  return new EmbedBuilder()
    .setColor(COLOR)
    .setTitle(truncateText(t("PLAYER_TITLE"), EMBED_TITLE_LIMIT))
    .setDescription(`**${t("PLAYER_NOW_PLAYING")}:**\n${markdownLink(title, track.info.uri)}`)
    .setThumbnail(safeLinkUrl(track.info.artworkUrl))
    .addFields(
      { name: t("PLAYER_ARTIST"), value: escapeTruncated(track.info.author || "Unknown", EMBED_FIELD_VALUE_LIMIT), inline: true },
      { name: t("PLAYER_DURATION"), value: formatDuration(track.info.duration || 0), inline: true },
      { name: t("PLAYER_QUEUE_COUNT"), value: t("PLAYER_SONGS_COUNT", player.queue.tracks.length), inline: true },
      ...requesterField(track, t),
    )
    .setFooter({ text: footerText(player, t, autoplay) })
    .setTimestamp();
}

function button(customId: string, emoji: string, style: ButtonStyle): ButtonBuilder {
  return new ButtonBuilder().setCustomId(customId).setEmoji(emoji).setStyle(style);
}

const LOOP_EMOJI: Record<RepeatMode, string> = { off: "➡️", track: "🔂", queue: "🔁" };

export function buildPlayerButtons(player: PlayerView): ActionRowBuilder<ButtonBuilder>[] {
  return [
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      button("player:back", "⏮️", ButtonStyle.Secondary),
      button("player:rewind", "⏪", ButtonStyle.Secondary),
      button("player:playpause", player.paused ? "▶️" : "⏸️", ButtonStyle.Primary),
      button("player:forward", "⏩", ButtonStyle.Secondary),
      button("player:skip", "⏭️", ButtonStyle.Secondary),
    ),
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      button("player:stop", "⏹️", ButtonStyle.Danger),
      button("player:shuffle", "🔀", ButtonStyle.Secondary),
      button("player:loop", LOOP_EMOJI[player.repeatMode], player.repeatMode === "off" ? ButtonStyle.Secondary : ButtonStyle.Success),
      button("player:queue", "📜", ButtonStyle.Secondary),
      button("player:clear", "🗑️", ButtonStyle.Secondary),
    ),
  ];
}

export interface PlayerMessageDeps {
  client: Pick<Client, "channels">;
  manager: Pick<LavalinkManager, "getPlayer">;
  state: Pick<PlayerState, "isAutoplay">;
  t: Translate;
}

export class PlayerMessages {
  readonly #locations = new Map<string, Location>();

  constructor(private readonly deps: PlayerMessageDeps) {}

  has(guildId: string): boolean {
    return this.#locations.has(guildId);
  }

  #render(player: Player, track: Track) {
    const autoplay = this.deps.state.isAutoplay(player.guildId);
    return { embeds: [buildPlayerEmbed(player, track, { t: this.deps.t, autoplay })], components: buildPlayerButtons(player) };
  }

  async send(channel: SendableChannels, player: Player): Promise<Message | undefined> {
    const track = player.queue.current;
    if (!track) return undefined;
    const message = await channel.send(this.#render(player, track));
    this.#locations.set(player.guildId, { messageId: message.id, channelId: channel.id });
    return message;
  }

  // Falls back to the player's text channel so failure notices still land after the embed is gone.
  // The channel is read before the first await: callers clean the guild up right after calling this.
  async sendToPlayerChannel(guildId: string, content: string): Promise<void> {
    const channelId = this.#locations.get(guildId)?.channelId ?? this.deps.manager.getPlayer(guildId)?.textChannelId;
    const channel = channelId ? this.deps.client.channels.cache.get(channelId) : undefined;
    if (!channel?.isSendable()) return;
    try {
      // Mentions are suppressed: with autoplay the interpolated title can come from a track nobody chose.
      await channel.send({ content, allowedMentions: { parse: [] } });
    } catch (error) {
      logger.debug(`Failed to send player channel message: ${errorMessage(error)}`);
    }
  }

  async update(guildId: string): Promise<void> {
    const player = this.deps.manager.getPlayer(guildId);
    const track = player?.queue.current;
    const location = this.#locations.get(guildId);
    if (!player || !track || !location) return;
    const channel = this.deps.client.channels.cache.get(location.channelId);
    if (!channel?.isTextBased()) return;
    try {
      const message = channel.messages.cache.get(location.messageId) ?? (await channel.messages.fetch(location.messageId));
      await message.edit(this.#render(player, track));
    } catch (error) {
      logger.error("Error updating player:", error);
      this.#locations.delete(guildId);
    }
  }

  async delete(guildId: string): Promise<void> {
    const location = this.#locations.get(guildId);
    if (!location) return;
    this.#locations.delete(guildId);
    const channel = this.deps.client.channels.cache.get(location.channelId);
    if (!channel?.isTextBased()) return;
    // The message may already be gone (deleted by hand); nothing to do then.
    await channel.messages
      .fetch(location.messageId)
      .then((message) => message.delete())
      .catch(() => {});
  }
}
