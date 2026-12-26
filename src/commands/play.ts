import { InteractionContextType, SlashCommandBuilder } from "discord.js";
import { type PlayerContext, playerInChannel, type SlashRequest, searchTracks, showPlayer, withLavalinkErrors } from "../discord/guildPlayer.ts";
import { replyEphemeral } from "../discord/guards.ts";
import { checkPlaybackQuery } from "../guards/query.ts";
import { enqueue } from "../player/actions.ts";
import type { Command } from "./index.ts";
import { radioCommand } from "./radio.ts";
import { searchCommand } from "./search.ts";

// The reply is public and quotes a track title: no title may ping anyone.
type PlayEdit = { content: string; allowedMentions?: { parse: [] } };

export async function play(interaction: SlashRequest<PlayEdit>, ctx: PlayerContext): Promise<void> {
  const voiceChannelId = interaction.member.voice.channelId;
  if (!voiceChannelId) {
    await replyEphemeral(interaction, ctx.t("NOT_IN_VOICE"));
    return;
  }
  const check = await checkPlaybackQuery(interaction.options.getString("query", true));
  if (!check.ok) {
    await replyEphemeral(interaction, ctx.t(check.reason));
    return;
  }
  if (!ctx.lavalink.isAvailable()) {
    await replyEphemeral(interaction, ctx.t("LAVALINK_UNAVAILABLE"));
    return;
  }
  await interaction.deferReply();
  const target = playerInChannel(ctx, { guildId: interaction.guildId, voiceChannelId, textChannelId: interaction.channelId });
  if (!target) {
    await interaction.editReply({ content: ctx.t("ERROR_SAME_VOICE_CHANNEL") });
    return;
  }
  const { player } = target;
  if (!player.connected) await player.connect();
  const found = await searchTracks(player, check.query, interaction.user);
  const next = interaction.options.getBoolean("next") ?? false;
  const result = await enqueue(player, found, { next, requester: interaction.user });
  await interaction.editReply({ content: ctx.t(result.key, ...(result.args ?? [])), allowedMentions: { parse: [] } });
  if (result.ok) await showPlayer(ctx, player, interaction.channelId);
}

export const playCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("play")
    .setDescription("Plays a song from YouTube.")
    .setContexts(InteractionContextType.Guild)
    .addStringOption((option) =>
      option.setName("query").setDescription("The song to play (URL or search query).").setRequired(true).setMaxLength(500),
    )
    .addBooleanOption((option) => option.setName("next").setDescription("Add the song to play next in the queue.").setRequired(false)),
  async execute(interaction, ctx) {
    if (!interaction.inCachedGuild()) return;
    await withLavalinkErrors(interaction, ctx, "play", () => play(interaction, ctx));
  },
};

export const playCommands: readonly Command[] = [playCommand, searchCommand, radioCommand];
