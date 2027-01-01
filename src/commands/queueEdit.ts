// /remove, /move and /seek. Rules live in player/actions.ts.
import { SlashCommandBuilder } from "discord.js";
import type { Player } from "lavalink-client";
import { replyEphemeral, requirePlayer } from "../discord/guards.ts";
import { formatDuration } from "../discord/text.ts";
import { moveTrack, removeTrack, seek } from "../player/actions.ts";
import type { Command } from "./index.ts";
import { type PlaybackContext, type PlaybackView, resultText } from "./playbackContext.ts";
import { refuseWithoutVote, type VoteView } from "./voteSkip.ts";

interface PositionView extends PlaybackView {
  options: { getInteger(name: string, required: true): number };
}

interface SeekView extends VoteView {
  options: { getString(name: string, required: true): string };
}

// [hours:]minutes:seconds. Minutes go past 59 only without hours, so 90:00 works.
const CLOCK = /^(?:(\d{1,2}):(?=[0-5]?\d:))?(\d{1,3}):([0-5]\d)$/;
const UNITS = /^(?:(\d{1,2})h)?\s*(?:(\d{1,3})m)?\s*(?:(\d{1,5})s)?$/;
const SECONDS = /^\d{1,5}$/;

// Milliseconds, or undefined for text that is not a time.
export function parsePosition(input: string): number | undefined {
  const text = input.trim().toLowerCase();
  if (text === "") return undefined;
  if (SECONDS.test(text)) return Number(text) * 1000;
  const match = CLOCK.exec(text) ?? UNITS.exec(text);
  if (!match) return undefined;
  const [hours = 0, minutes = 0, seconds = 0] = match.slice(1).map((part) => Number(part ?? 0));
  return ((hours * 60 + minutes) * 60 + seconds) * 1000;
}

async function seekReply(player: Player, ctx: PlaybackContext, input: string): Promise<string> {
  const position = parsePosition(input);
  if (position === undefined) return ctx.t("SEEK_INVALID");
  const info = player.queue.current?.info;
  // The action takes a point past the end as the end, which here would skip the song on a typo.
  if (info && !info.isStream && info.isSeekable && position >= info.duration) return ctx.t("SEEK_PAST_END", formatDuration(info.duration));
  return resultText(ctx.t, await seek(player, ctx, position));
}

export const removeCommand = {
  data: new SlashCommandBuilder()
    .setName("remove")
    .setDescription("Removes one song from the queue.")
    .addIntegerOption((option) => option.setName("position").setDescription("The song's number in /queue").setRequired(true).setMinValue(1)),
  async execute(interaction: PositionView, ctx: PlaybackContext): Promise<void> {
    const player = await requirePlayer(interaction, ctx, { requireQueue: true });
    if (!player) return;
    const result = await removeTrack(player, ctx, interaction.options.getInteger("position", true));
    await replyEphemeral(interaction, resultText(ctx.t, result));
  },
} satisfies Command;

export const moveCommand = {
  data: new SlashCommandBuilder()
    .setName("move")
    .setDescription("Moves a song to another place in the queue.")
    .addIntegerOption((option) => option.setName("from").setDescription("The song's number in /queue").setRequired(true).setMinValue(1))
    .addIntegerOption((option) => option.setName("to").setDescription("Its new number; 1 plays next").setRequired(true).setMinValue(1)),
  async execute(interaction: PositionView, ctx: PlaybackContext): Promise<void> {
    const player = await requirePlayer(interaction, ctx, { requireQueue: true });
    if (!player) return;
    const places = { from: interaction.options.getInteger("from", true), to: interaction.options.getInteger("to", true) };
    await replyEphemeral(interaction, resultText(ctx.t, await moveTrack(player, ctx, places)));
  },
} satisfies Command;

export const seekCommand = {
  data: new SlashCommandBuilder()
    .setName("seek")
    .setDescription("Moves to a point of the current song.")
    .addStringOption((option) => option.setName("position").setDescription("Where to go, e.g. 1:30, 90 or 1m30s").setRequired(true).setMaxLength(20)),
  async execute(interaction: SeekView, ctx: PlaybackContext): Promise<void> {
    const player = await requirePlayer(interaction, ctx);
    // A seek to the last second would end the song without a vote.
    if (!player || (await refuseWithoutVote(interaction, player, ctx))) return;
    await replyEphemeral(interaction, await seekReply(player, ctx, interaction.options.getString("position", true)));
  },
} satisfies Command;

export const queueEditCommands: readonly Command[] = [removeCommand, moveCommand, seekCommand];
