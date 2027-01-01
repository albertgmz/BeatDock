import { InteractionContextType, SlashCommandBuilder } from "discord.js";
import type { Player } from "lavalink-client";
import type { Config } from "../config.ts";
import { type PlayerContext, type PlayerPlace, playerInChannel, requestSongs, type SlashRequest, showPlayer, withLavalinkErrors } from "../discord/guildPlayer.ts";
import { replyEphemeral } from "../discord/guards.ts";
import { checkPlaybackQuery } from "../guards/query.ts";
import type { MessageKey } from "../i18n.ts";
import { type ActionContext, type ActionResult, enqueue, radio as startRadio } from "../player/actions.ts";
import type { Command } from "./index.ts";

// The reply is public and quotes a track title: no title may ping anyone.
type RadioEdit = { content: string; allowedMentions?: { parse: [] } };
type RadioRequest = Omit<SlashRequest<RadioEdit>, "options"> & { options: { getString(name: string): string | null } };
type RadioContext = PlayerContext & ActionContext & { config: Pick<Config, "defaultVolume" | "autoplayTargetCount"> };

// The song to look for, undefined to go on from the current one, or why there is no radio.
async function radioQuery(interaction: RadioRequest, ctx: RadioContext): Promise<{ query?: string } | { refusal: MessageKey }> {
  const song = interaction.options.getString("song");
  const check = song === null ? undefined : await checkPlaybackQuery(song);
  if (check && !check.ok) return { refusal: check.reason };
  if (!ctx.lavalink.isAvailable()) return { refusal: "LAVALINK_UNAVAILABLE" };
  if (!check && !ctx.lavalink.manager.getPlayer(interaction.guildId)?.queue.current) return { refusal: "NOTHING_PLAYING" };
  return { query: check?.query };
}

interface Radio {
  player: Player;
  result: ActionResult;
}

// Undefined: the bot sits in another voice channel.
async function run(interaction: RadioRequest, ctx: RadioContext, place: PlayerPlace, query: string | undefined): Promise<Radio | undefined> {
  const target = ctx.config.autoplayTargetCount;
  if (query === undefined) {
    const player = playerInChannel(ctx, place)?.player;
    return player && { player, result: await startRadio(player, ctx, { target }) };
  }
  const requester = interaction.user;
  return requestSongs(ctx, { place, query, requester }, async (player, { tracks }) => {
    const queued = await enqueue(player, { loadType: "search", tracks: tracks.slice(0, 1), playlist: null }, { requester });
    return { player, result: queued.ok ? await startRadio(player, ctx, { target, song: queued.tracks[0] }) : queued };
  });
}

export async function radio(interaction: RadioRequest, ctx: RadioContext): Promise<void> {
  const voiceChannelId = interaction.member.voice.channelId;
  if (!voiceChannelId) {
    await replyEphemeral(interaction, ctx.t("NOT_IN_VOICE"));
    return;
  }
  const request = await radioQuery(interaction, ctx);
  if ("refusal" in request) {
    await replyEphemeral(interaction, ctx.t(request.refusal));
    return;
  }
  await interaction.deferReply();
  const place = { guildId: interaction.guildId, voiceChannelId, textChannelId: interaction.channelId };
  const done = await run(interaction, ctx, place, request.query);
  if (!done) {
    await interaction.editReply({ content: ctx.t("ERROR_SAME_VOICE_CHANNEL") });
    return;
  }
  const { player, result } = done;
  await interaction.editReply({ content: ctx.t(result.key, ...(result.args ?? [])), allowedMentions: { parse: [] } });
  if (player.queue.current) await showPlayer(ctx, player, interaction.channelId);
}

export const radioCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("radio")
    .setDescription("Queues songs like one you choose, or like the current one.")
    .setContexts(InteractionContextType.Guild)
    .addStringOption((option) =>
      option.setName("song").setDescription("Song name or YouTube link (default: the current song).").setRequired(false).setMaxLength(500),
    ),
  async execute(interaction, ctx) {
    if (!interaction.inCachedGuild()) return;
    await withLavalinkErrors(interaction, ctx, "radio", () => radio(interaction, ctx));
  },
};
