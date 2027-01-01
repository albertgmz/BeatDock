// Playback control slash commands. Rules live in player/actions.ts; these only check, run and reply.
import { MessageFlags, SlashCommandBuilder } from "discord.js";
import type { RepeatMode } from "lavalink-client";
import { replyEphemeral, requirePlayer } from "../discord/guards.ts";
import { buildPlayerEmbed } from "../discord/playerMessage.ts";
import type { MessageKey } from "../i18n.ts";
import { replyQueue } from "../interactions/queue.ts";
import {
  clear,
  cycleLoop,
  nowPlaying,
  setVolume,
  shuffle,
  toggleAutoplay,
  togglePause,
} from "../player/actions.ts";
import type { Command } from "./index.ts";
import { type PlaybackContext, type PlaybackView, type PlayerAction, resultText } from "./playbackContext.ts";
import { replyBack, replySkip, replyStop, type VoteView } from "./voteSkip.ts";

interface VolumeView extends PlaybackView {
  options: { getInteger(name: string, required: true): number };
}

interface PlaybackCommand<I extends PlaybackView = PlaybackView> {
  data: Command["data"];
  execute(interaction: I, ctx: PlaybackContext): Promise<void>;
}

function actionCommand(name: string, description: string, action: PlayerAction, requireQueue = false): PlaybackCommand {
  return {
    data: new SlashCommandBuilder().setName(name).setDescription(description),
    async execute(interaction, ctx) {
      const player = await requirePlayer(interaction, ctx, { requireQueue });
      if (!player) return;
      await replyEphemeral(interaction, resultText(ctx.t, await action(player, ctx)));
    },
  };
}

// The commands that can end the current song, so others may have a say.
function votedCommand(name: string, description: string, reply: typeof replySkip): PlaybackCommand<VoteView> {
  return {
    data: new SlashCommandBuilder().setName(name).setDescription(description),
    async execute(interaction, ctx) {
      const player = await requirePlayer(interaction, ctx);
      if (player) await reply(interaction, player, ctx);
    },
  };
}

const volume: PlaybackCommand<VolumeView> = {
  data: new SlashCommandBuilder()
    .setName("volume")
    .setDescription("Adjusts the playback volume.")
    .addIntegerOption((option) =>
      option.setName("level").setDescription("Volume level (1-100)").setRequired(true).setMinValue(1).setMaxValue(100),
    ),
  async execute(interaction, ctx) {
    const player = await requirePlayer(interaction, ctx);
    if (!player) return;
    const result = await setVolume(player, ctx, interaction.options.getInteger("level", true));
    await replyEphemeral(interaction, resultText(ctx.t, result));
  },
};

const queue: PlaybackCommand = {
  data: new SlashCommandBuilder().setName("queue").setDescription("Displays the song queue."),
  async execute(interaction, ctx) {
    const player = await requirePlayer(interaction, ctx, { requireQueue: true });
    if (player) await replyQueue(interaction, player, ctx);
  },
};

const LOOP_FIELD: Record<Exclude<RepeatMode, "off">, { icon: string; key: MessageKey }> = {
  track: { icon: "🔂", key: "LOOP_STATUS_TRACK" },
  queue: { icon: "🔁", key: "LOOP_STATUS_QUEUE" },
};

const nowplaying: PlaybackCommand = {
  data: new SlashCommandBuilder().setName("nowplaying").setDescription("Shows information about the currently playing song."),
  async execute(interaction, ctx) {
    const player = await requirePlayer(interaction, ctx);
    if (!player) return;
    const result = nowPlaying(player, ctx);
    if (!result.ok) {
      await replyEphemeral(interaction, resultText(ctx.t, result));
      return;
    }
    const { track, autoplay, repeatMode } = result.snapshot;
    const embed = buildPlayerEmbed(player, track, { t: ctx.t, autoplay });
    if (repeatMode !== "off") {
      const { icon, key } = LOOP_FIELD[repeatMode];
      embed.addFields({ name: ctx.t("LOOP_STATUS"), value: `${icon} ${ctx.t(key)}`, inline: true });
    }
    await interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
  },
};

export const playback = {
  pause: actionCommand("pause", "Pauses or resumes playback.", togglePause),
  skip: votedCommand("skip", "Skips the current song.", replySkip),
  back: votedCommand("back", "Goes back to the previous song.", replyBack),
  stop: votedCommand("stop", "Stops playback and clears the queue.", replyStop),
  shuffle: actionCommand("shuffle", "Shuffles the queue.", shuffle, true),
  loop: actionCommand("loop", "Toggle loop mode for the current track or queue.", cycleLoop),
  volume,
  clear: actionCommand("clear", "Clears the queue.", clear, true),
  autoplay: actionCommand("autoplay", "Toggle autoplay mode to automatically play related songs.", toggleAutoplay),
  queue,
  nowplaying,
};

export const playbackCommands: readonly Command[] = Object.values(playback);
