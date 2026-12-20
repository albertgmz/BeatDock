import { InteractionContextType, MessageFlags, SlashCommandBuilder } from "discord.js";
import { type PlayerContext, playerInChannel, type SlashRequest, searchTracks, withLavalinkErrors } from "../discord/guildPlayer.ts";
import { replyEphemeral } from "../discord/guards.ts";
import { searchPage, searchSessions } from "../discord/searchSessions.ts";
import { checkSearchQuery } from "../guards/query.ts";
import { type SearchView, searchView } from "../interactions/search.ts";
import type { Command } from "./index.ts";

type SearchEdit = { content: string } | SearchView;

export async function search(interaction: SlashRequest<SearchEdit>, ctx: PlayerContext): Promise<void> {
  const check = await checkSearchQuery(interaction.options.getString("query", true));
  if (!check.ok) {
    await replyEphemeral(interaction, ctx.t(check.reason));
    return;
  }
  const voiceChannelId = interaction.member.voice.channelId;
  if (!voiceChannelId) {
    await replyEphemeral(interaction, ctx.t("NOT_IN_VOICE"));
    return;
  }
  if (!ctx.lavalink.isAvailable()) {
    await replyEphemeral(interaction, ctx.t("LAVALINK_UNAVAILABLE"));
    return;
  }
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const place = { guildId: interaction.guildId, voiceChannelId, textChannelId: interaction.channelId };
  // The player only joins voice once a track is picked.
  const target = playerInChannel(ctx, place);
  if (!target) {
    await interaction.editReply({ content: ctx.t("ERROR_SAME_VOICE_CHANNEL") });
    return;
  }
  const { tracks } = await searchTracks(target.player, check.query, interaction.user);
  if (tracks.length === 0) {
    if (target.created && !target.player.connected) await target.player.destroy();
    await interaction.editReply({ content: ctx.t("NO_RESULTS") });
    return;
  }
  const session = searchSessions.create({ ...place, userId: interaction.user.id, query: check.query, tracks });
  await interaction.editReply(searchView(ctx.t, session, searchPage(session)));
}

export const searchCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("search")
    .setDescription("Search for music and select tracks to add to the queue.")
    .setContexts(InteractionContextType.Guild)
    .addStringOption((option) => option.setName("query").setDescription("Search query for music (max 200 characters).").setRequired(true)),
  async execute(interaction, ctx) {
    if (!interaction.inCachedGuild()) return;
    await withLavalinkErrors(interaction, ctx, "search", () => search(interaction, ctx));
  },
};
