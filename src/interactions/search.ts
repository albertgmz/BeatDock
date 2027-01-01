// The /search results message: its view and its buttons and track picker.
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, type MessageActionRowComponentBuilder } from "discord.js";
import type { Track } from "lavalink-client";
import { icon } from "../discord/icons.ts";
import { createGuildPlayer, inTurn, type PlayerContext, playerSettled, showPlayer } from "../discord/guildPlayer.ts";
import { type Repliable, replyEphemeral } from "../discord/guards.ts";
import { type SearchSession, searchPage, searchSessions } from "../discord/searchSessions.ts";
import { escapeTruncated, formatDuration, type Translate } from "../discord/text.ts";
import { createTrackSelectMenu } from "../discord/trackSelectMenu.ts";
import { logger } from "../logger.ts";
import { type ActionContext, enqueue, type Page, stop } from "../player/actions.ts";
import type { ComponentHandler } from "./index.ts";

const COLOR = 0x0099ff;
// Leaves room for the "25. " prefix inside the 256-character field name.
const FIELD_TITLE_LIMIT = 250;
// Leaves room for the artist and duration labels inside the 1024-character field value.
const FIELD_AUTHOR_LIMIT = 900;

export interface SearchView {
  embeds: EmbedBuilder[];
  components: ActionRowBuilder<MessageActionRowComponentBuilder>[];
}

function searchEmbed(t: Translate, page: Page<Track>, query: string): EmbedBuilder {
  const fields = page.items.map((track, index) => ({
    name: `${page.startIndex + index + 1}. ${escapeTruncated(track.info.title || t("UNKNOWN_TITLE"), FIELD_TITLE_LIMIT)}`,
    value: `**${t("SEARCH_ARTIST")}:** ${escapeTruncated(track.info.author || "Unknown", FIELD_AUTHOR_LIMIT)}\n**${t("SEARCH_DURATION")}:** ${formatDuration(track.info.duration || 0)}`,
    inline: false,
  }));
  return new EmbedBuilder()
    .setColor(COLOR)
    .setTitle(t("SEARCH_RESULTS_TITLE"))
    .setDescription(t("SEARCH_QUERY", query))
    .setFooter({ text: t("SEARCH_PAGINATION_FOOTER", page.currentPage, page.totalPages, page.totalItems) })
    .setTimestamp()
    .addFields(fields);
}

function navButton(action: "prev" | "next", sessionId: string): ButtonBuilder {
  return new ButtonBuilder().setCustomId(`search:${action}:${sessionId}`).setEmoji(icon(action === "prev" ? "previous" : "next")).setStyle(ButtonStyle.Secondary);
}

function resultRows(t: Translate, page: Page<Track>, sessionId: string): ActionRowBuilder<MessageActionRowComponentBuilder>[] {
  const select = createTrackSelectMenu(page.items, {
    customId: `search:select:${sessionId}`,
    placeholder: t("SEARCH_SELECT_PLACEHOLDER"),
    startIndex: page.startIndex,
  });
  const nav = new ActionRowBuilder<MessageActionRowComponentBuilder>();
  if (page.hasPrevious) nav.addComponents(navButton("prev", sessionId));
  if (page.hasNext) nav.addComponents(navButton("next", sessionId));
  nav.addComponents(
    new ButtonBuilder().setCustomId(`search:cancel:${sessionId}`).setLabel(t("SEARCH_CANCEL")).setEmoji(icon("cancel")).setStyle(ButtonStyle.Danger),
  );
  return [new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(select), nav];
}

export function searchView(t: Translate, session: SearchSession, page: Page<Track>): SearchView {
  return { embeds: [searchEmbed(t, page, session.query)], components: resultRows(t, page, session.id) };
}

interface ViewUpdate {
  content?: string;
  embeds: EmbedBuilder[];
  components: ActionRowBuilder<MessageActionRowComponentBuilder>[];
}

// A cached-guild button or string select menu, reduced to what the search flow reads.
export interface SearchComponentView extends Repliable {
  customId: string;
  user: { id: string };
  member: { voice: { channelId: string | null } };
  // Select menus only.
  values?: readonly string[];
  update(options: ViewUpdate): Promise<unknown>;
  deferUpdate(): Promise<unknown>;
  editReply(options: ViewUpdate): Promise<unknown>;
}

export type SearchContext = PlayerContext & ActionContext;

type SearchAction = (interaction: SearchComponentView, ctx: SearchContext, session: SearchSession) => Promise<void>;

const cleared = (content: string): ViewUpdate => ({ content, embeds: [], components: [] });

function turnPage(delta: number): SearchAction {
  return async (interaction, ctx, session) => {
    await interaction.editReply(searchView(ctx.t, session, searchPage(session, delta)));
  };
}

// As in 2.x, a new player joins the channel /search ran in; the user only has to be in some voice channel.
const select: SearchAction = async (interaction, ctx, session) => {
  const track = session.tracks[Number.parseInt(interaction.values?.[0] ?? "", 10)];
  if (!track) return;
  if (!interaction.member.voice.channelId) {
    await replyEphemeral(interaction, ctx.t("NOT_IN_VOICE"));
    return;
  }
  const player = await inTurn(session.guildId, async () => {
    await playerSettled(ctx, session.guildId);
    const live = ctx.lavalink.manager.getPlayer(session.guildId) ?? createGuildPlayer(ctx, session);
    if (!live.connected) await live.connect();
    await enqueue(live, track, { requester: interaction.user });
    return live;
  });
  await showPlayer(ctx, player, session.textChannelId);
  searchSessions.delete(session.id);
  await interaction.editReply(cleared(ctx.t("SEARCH_TRACK_ADDED", track.info.title || null)));
};

// A player /search created only to search is dropped; one that is in use stays.
const cancel: SearchAction = async (interaction, ctx, session) => {
  const player = ctx.lavalink.manager.getPlayer(session.guildId);
  if (player && !player.connected && !player.playing) await stop(player, ctx);
  searchSessions.delete(session.id);
  await interaction.editReply(cleared(ctx.t("SEARCH_CANCELLED")));
};

const ACTIONS: Partial<Record<string, SearchAction>> = { prev: turnPage(-1), next: turnPage(1), select, cancel };

async function runSearchComponent(interaction: SearchComponentView, ctx: SearchContext): Promise<void> {
  const [, action = "", sessionId = ""] = interaction.customId.split(":");
  const session = searchSessions.get(sessionId);
  if (!session) {
    await interaction.update(cleared(ctx.t("SEARCH_SESSION_EXPIRED")));
    return;
  }
  if (session.userId !== interaction.user.id) {
    await replyEphemeral(interaction, ctx.t("SEARCH_NOT_YOUR_SESSION"));
    return;
  }
  if (!ctx.lavalink.isAvailable()) {
    await replyEphemeral(interaction, ctx.t("LAVALINK_UNAVAILABLE"));
    return;
  }
  await interaction.deferUpdate();
  await ACTIONS[action]?.(interaction, ctx, session);
}

export async function handleSearchComponent(interaction: SearchComponentView, ctx: SearchContext): Promise<void> {
  try {
    await runSearchComponent(interaction, ctx);
  } catch (error) {
    logger.error("Error handling search navigation:", error);
    await replyEphemeral(interaction, ctx.t("SEARCH_INTERACTION_ERROR")).catch(() => {});
  }
}

export const searchComponents: readonly ComponentHandler[] = [
  {
    prefix: "search",
    handle: async (interaction, ctx) => {
      if (interaction.inCachedGuild()) await handleSearchComponent(interaction, ctx);
    },
  },
];
