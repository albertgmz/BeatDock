// The player message buttons (player:<action>). Rules live in player/actions.ts.
import type { APIInteractionGuildMember, GuildMember } from "discord.js";
import type { Player } from "lavalink-client";
import { type PlaybackContext, type PlaybackView, type PlayerAction, resultText } from "../commands/playbackContext.ts";
import { replyBack, replySkip, replyStop } from "../commands/voteSkip.ts";
import { replyEphemeral, requirePlayer, requireSameVoice } from "../discord/guards.ts";
import { clear, cycleLoop, shuffle, togglePause } from "../player/actions.ts";
import type { ComponentHandler } from "./index.ts";
import { replyQueue } from "./queue.ts";

export interface PlayerButtonView extends PlaybackView {
  customId: string;
  member: GuildMember | APIInteractionGuildMember | null;
}

type Press = (interaction: PlayerButtonView, player: Player, ctx: PlaybackContext) => Promise<unknown>;

const answer =
  (action: PlayerAction): Press =>
  async (interaction, player, ctx) =>
    replyEphemeral(interaction, resultText(ctx.t, await action(player, ctx)));

const BUTTONS = new Map<string, Press>([
  ["back", replyBack],
  ["playpause", answer(togglePause)],
  ["skip", replySkip],
  ["stop", replyStop],
  ["shuffle", answer(shuffle)],
  ["clear", answer(clear)],
  ["loop", answer(cycleLoop)],
  ["queue", replyQueue],
]);

export async function handlePlayerButton(interaction: PlayerButtonView, ctx: PlaybackContext): Promise<void> {
  const press = BUTTONS.get(interaction.customId.split(":")[1] ?? "");
  if (!press) return;
  const player = await requirePlayer(interaction, ctx);
  if (!player || !(await requireSameVoice(interaction, player, ctx))) return;
  await press(interaction, player, ctx);
}

export const playerComponents: readonly ComponentHandler[] = [{ prefix: "player", handle: handlePlayerButton }];
