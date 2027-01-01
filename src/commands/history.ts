// /history: the tracks this guild played, newest first, with page buttons (src/interactions/history.ts).
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  InteractionContextType,
  MessageFlags,
  SlashCommandBuilder,
} from "discord.js";
import { type IconName, icon } from "../discord/icons.ts";
import { escapeTruncated, markdownLink, type Translate, truncateText } from "../discord/text.ts";
import { HISTORY_LIMIT, type HistoryStore, type PlayedTrack } from "../history/store.ts";
import type { Command } from "./index.ts";

const COLOR = 0x0099ff;
const PAGE_SIZE = 10;
const TITLE_LENGTH = 60;
const AUTHOR_LENGTH = 30;
// Discord's embed description limit, shared by the page's lines.
const LINE_BUDGET = Math.floor(4096 / PAGE_SIZE) - 1;
const NO_MENTIONS: HistoryMessage["allowedMentions"] = { parse: [] };

export interface HistoryMessage {
  content?: string;
  embeds: EmbedBuilder[];
  components: ActionRowBuilder<ButtonBuilder>[];
  allowedMentions: { parse: [] };
}

function requestedBy(entry: PlayedTrack, t: Translate): string | undefined {
  if (entry.autoplay) return t("AUTOPLAY_REQUESTER");
  return entry.requesterId ? `<@${entry.requesterId}>` : undefined;
}

// A link too long for its share of the description falls back to the plain title.
function historyLine(entry: PlayedTrack, position: number, t: Translate): string {
  const rest = [escapeTruncated(entry.author, AUTHOR_LENGTH), requestedBy(entry, t), `<t:${Math.floor(entry.playedAt / 1000)}:R>`]
    .filter(Boolean)
    .join(" · ");
  const linked = `${position}. ${markdownLink(truncateText(entry.title, TITLE_LENGTH), entry.uri)} — ${rest}`;
  if (linked.length <= LINE_BUDGET) return linked;
  return `${position}. ${escapeTruncated(entry.title, TITLE_LENGTH)} — ${rest}`;
}

function navButton(customId: string, name: IconName, disabled: boolean): ButtonBuilder {
  return new ButtonBuilder().setCustomId(customId).setEmoji(icon(name)).setStyle(ButtonStyle.Secondary).setDisabled(disabled);
}

function navRow(page: number, totalPages: number): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    navButton("history:first:1", "first", page === 1),
    navButton(`history:prev:${page - 1}`, "previous", page === 1),
    navButton(`history:next:${page + 1}`, "next", page === totalPages),
    navButton(`history:last:${totalPages}`, "last", page === totalPages),
  );
}

// The page is clamped to the history as it is now, so a stale button never points past the end.
export function historyMessage(history: Pick<HistoryStore, "list" | "count">, guildId: string, page: number, t: Translate): HistoryMessage {
  const total = Math.min(history.count(guildId), HISTORY_LIMIT);
  if (total === 0) return { content: t("HISTORY_EMPTY"), embeds: [], components: [], allowedMentions: NO_MENTIONS };
  const totalPages = Math.ceil(total / PAGE_SIZE);
  const current = Math.min(Math.max(1, page), totalPages);
  const offset = (current - 1) * PAGE_SIZE;
  const entries = history.list(guildId, { limit: PAGE_SIZE, offset });
  const embed = new EmbedBuilder()
    .setColor(COLOR)
    .setTitle(t("HISTORY_TITLE"))
    .setDescription(entries.map((entry, index) => historyLine(entry, offset + index + 1, t)).join("\n"))
    .setFooter({ text: `${t("QUEUE_PAGE_FOOTER", current, totalPages)} • ${t("HISTORY_FOOTER", total)}` });
  return { embeds: [embed], components: totalPages > 1 ? [navRow(current, totalPages)] : [], allowedMentions: NO_MENTIONS };
}

export const historyCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("history")
    .setDescription("Shows songs this server played recently.")
    .setContexts(InteractionContextType.Guild),
  async execute(interaction, ctx) {
    if (!interaction.guildId) return;
    await interaction.reply({ ...historyMessage(ctx.history, interaction.guildId, 1, ctx.t), flags: MessageFlags.Ephemeral });
  },
};
