// The paginated queue message (/queue and the player's queue button), its page buttons and its track picker.
import {
  ActionRowBuilder,
  type APIInteractionGuildMember,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  type GuildMember,
  type InteractionReplyOptions,
  type InteractionUpdateOptions,
  MessageFlags,
  type StringSelectMenuBuilder,
} from "discord.js";
import type { Player } from "lavalink-client";
import { type PlaybackContext, type PlaybackView, resultText } from "../commands/playbackContext.ts";
import { refuseWithoutVote } from "../commands/voteSkip.ts";
import { type IconName, icon } from "../discord/icons.ts";
import { replyEphemeral, requirePlayer, requireSameVoice } from "../discord/guards.ts";
import { escapeTruncated, type Translate } from "../discord/text.ts";
import { createTrackSelectMenu } from "../discord/trackSelectMenu.ts";
import { type ActionResult, jumpTo, type Page, queuePage } from "../player/actions.ts";
import type { ComponentHandler } from "./index.ts";

const COLOR = 0x0099ff;
const TITLE_LENGTH = 45;
const ARTIST_LENGTH = 20;
const PAGE_ACTIONS = new Set(["first", "prev", "next", "last"]);

interface QueueItem {
  info: { title: string; author?: string };
}

type QueueRow = ActionRowBuilder<ButtonBuilder> | ActionRowBuilder<StringSelectMenuBuilder>;

export interface QueueMessage {
  content?: string;
  embeds: EmbedBuilder[];
  components: QueueRow[];
}

function trackLine(track: QueueItem, position: number): string {
  const title = escapeTruncated(track.info.title, TITLE_LENGTH);
  return `${position}. ${title} — ${escapeTruncated(track.info.author ?? "", ARTIST_LENGTH)}`;
}

function navButton(customId: string, name: IconName, disabled: boolean): ButtonBuilder {
  return new ButtonBuilder().setCustomId(customId).setEmoji(icon(name)).setStyle(ButtonStyle.Secondary).setDisabled(disabled);
}

// Built from the page actually shown, so a stale page number never points past the end.
function navRow({ currentPage, totalPages, hasPrevious, hasNext }: Page<QueueItem>): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    navButton("queue:first:1", "first", currentPage === 1),
    navButton(`queue:prev:${currentPage - 1}`, "previous", !hasPrevious),
    navButton(`queue:next:${currentPage + 1}`, "next", !hasNext),
    navButton(`queue:last:${totalPages}`, "last", currentPage === totalPages),
  );
}

// A refusal (empty queue) is plain text that also clears the embed and buttons it replaces.
export function queueMessage(result: ActionResult<{ page: Page<QueueItem> }>, t: Translate): QueueMessage {
  if (!result.ok) return { content: resultText(t, result), embeds: [], components: [] };
  const { page } = result;
  const embed = new EmbedBuilder()
    .setColor(COLOR)
    .setTitle(resultText(t, result))
    .setDescription(page.items.map((track, index) => trackLine(track, page.startIndex + index + 1)).join("\n"))
    .setFooter({ text: t("QUEUE_PAGE_FOOTER", page.currentPage, page.totalPages) });
  const picker = createTrackSelectMenu(page.items, {
    customId: "queue:select",
    placeholder: t("QUEUE_SELECT_PLACEHOLDER"),
    startIndex: page.startIndex,
    valueFormatter: (index) => `${index}:${page.currentPage}`,
  });
  const rows: QueueRow[] = page.totalPages > 1 ? [navRow(page)] : [];
  rows.push(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(picker));
  return { embeds: [embed], components: rows };
}

export function replyQueue(interaction: PlaybackView, player: Player, ctx: PlaybackContext): Promise<unknown> {
  return interaction.reply({ ...queueMessage(queuePage(player, 1), ctx.t), flags: MessageFlags.Ephemeral });
}

export interface QueueComponentView extends PlaybackView {
  customId: string;
  member: GuildMember | APIInteractionGuildMember | null;
  values?: readonly string[];
  reply(options: InteractionReplyOptions): Promise<unknown>;
  update(options: InteractionUpdateOptions): Promise<unknown>;
}

async function showPage(interaction: QueueComponentView, ctx: PlaybackContext, page: number): Promise<void> {
  const player = await requirePlayer(interaction, ctx);
  if (!player || Number.isNaN(page)) return;
  await interaction.update(queueMessage(queuePage(player, page), ctx.t));
}

// The picker value is `index:page`; only the index matters.
const pickedIndex = (values: readonly string[] | undefined): number => Number.parseInt(values?.[0]?.split(":")[0] ?? "", 10);

async function jump(interaction: QueueComponentView, ctx: PlaybackContext): Promise<void> {
  const player = await requirePlayer(interaction, ctx);
  if (!player || !(await requireSameVoice(interaction, player, ctx))) return;
  const index = pickedIndex(interaction.values);
  if (Number.isNaN(index) || (await refuseWithoutVote(interaction, player, ctx))) return;
  const result = await jumpTo(player, ctx, index);
  if (!result.ok && result.key !== "QUEUE_EMPTY") {
    await replyEphemeral(interaction, resultText(ctx.t, result));
    return;
  }
  await interaction.update(queueMessage(queuePage(player, 1), ctx.t));
  if (result.ok) await interaction.followUp({ content: resultText(ctx.t, result), flags: MessageFlags.Ephemeral });
}

export function handleQueueComponent(interaction: QueueComponentView, ctx: PlaybackContext): Promise<void> {
  const [, action = "", page = ""] = interaction.customId.split(":");
  if (action === "select") return jump(interaction, ctx);
  if (PAGE_ACTIONS.has(action)) return showPage(interaction, ctx, Number.parseInt(page, 10));
  return Promise.resolve();
}

export const queueComponents: readonly ComponentHandler[] = [{ prefix: "queue", handle: handleQueueComponent }];
