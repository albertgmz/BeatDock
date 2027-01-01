// The /filter panel: effects on page 1, EQ presets on page 2, toggled from a select menu.
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, MessageFlags, StringSelectMenuBuilder } from "discord.js";
import type { Player } from "lavalink-client";
import { type Repliable, replyEphemeral, requirePlayer, requireSameVoice } from "../discord/guards.ts";
import { type IconName, icon } from "../discord/icons.ts";
import type { Translate } from "../discord/text.ts";
import { logger } from "../logger.ts";
import {
  type ActionContext,
  type ActionResult,
  applyEqPreset,
  type EffectFilter,
  type EqPreset,
  type FilterView,
  isEffectFilter,
  isEqPreset,
  isFilterActive,
  resetFilters,
  toggleFilter,
} from "../player/actions.ts";
import type { ComponentHandler } from "./index.ts";

type FilterKey = EqPreset | EffectFilter | "reset";

interface FilterOption {
  key: FilterKey;
  label: string;
  description: string;
  emoji: string;
}

const EFFECTS: readonly FilterOption[] = [
  { key: "bassboost", label: "Bass Boost", description: "Boosted low frequencies", emoji: "🔊" },
  { key: "nightcore", label: "Nightcore", description: "Faster speed + higher pitch", emoji: "🌙" },
  { key: "vaporwave", label: "Vaporwave", description: "Slower speed + lower pitch", emoji: "🌊" },
  { key: "8d", label: "8D Audio", description: "Rotating stereo effect", emoji: "🎧" },
  { key: "karaoke", label: "Karaoke", description: "Removes vocals", emoji: "🎤" },
  { key: "tremolo", label: "Tremolo", description: "Volume oscillation", emoji: "〰️" },
  { key: "vibrato", label: "Vibrato", description: "Pitch oscillation", emoji: "🎵" },
  { key: "lowpass", label: "Low Pass", description: "Muffled/underwater sound", emoji: "🌀" },
  { key: "reset", label: "Reset All", description: "Clear all active filters", emoji: "🔄" },
];

const EQ_PRESETS: readonly FilterOption[] = [
  { key: "bassboost_low", label: "Bass Boost Low", description: "Light bass boost", emoji: "🔉" },
  { key: "bassboost_high", label: "Bass Boost High", description: "Heavy bass boost", emoji: "🔊" },
  { key: "rock", label: "Rock", description: "EQ preset for rock music", emoji: "🎸" },
  { key: "pop", label: "Pop", description: "EQ preset for pop music", emoji: "🎶" },
  { key: "electronic", label: "Electronic", description: "EQ preset for electronic music", emoji: "🎹" },
  { key: "gaming", label: "Gaming", description: "EQ preset for gaming", emoji: "🎮" },
  { key: "classic", label: "Classic", description: "EQ preset for classical music", emoji: "🎻" },
  { key: "fullsound", label: "Full Sound", description: "Enhanced full-range audio", emoji: "🔈" },
  { key: "bettermusic", label: "Better Music", description: "General audio enhancement", emoji: "✨" },
];

const PAGES = [EFFECTS, EQ_PRESETS] as const;
const ALL_OPTIONS = [...EFFECTS, ...EQ_PRESETS];

function isActive(player: FilterView, key: FilterKey): boolean {
  return key !== "reset" && isFilterActive(player, key);
}

export interface FilterResponse {
  embeds: EmbedBuilder[];
  components: (ActionRowBuilder<StringSelectMenuBuilder> | ActionRowBuilder<ButtonBuilder>)[];
}

function navButton(customId: string, name: IconName): ButtonBuilder {
  return new ButtonBuilder().setCustomId(customId).setEmoji(icon(name)).setStyle(ButtonStyle.Secondary);
}

function filterEmbed(player: FilterView, page: number, t: Translate): EmbedBuilder {
  const active = ALL_OPTIONS.filter((option) => isActive(player, option.key)).map((option) => option.label);
  const activeText = active.length > 0 ? `**${t("FILTER_ACTIVE")}:** ${active.join(", ")}` : t("FILTER_NONE_ACTIVE");
  return new EmbedBuilder()
    .setColor(0x0099ff)
    .setTitle(t("FILTER_TITLE"))
    .setDescription(`${activeText}\n\n${t("FILTER_SELECT")}`)
    .setFooter({ text: t("QUEUE_PAGE_FOOTER", page, PAGES.length) })
    .setTimestamp();
}

// page must be 1..PAGES.length.
export function buildFilterResponse(player: FilterView, page: number, t: Translate): FilterResponse {
  const items = PAGES[page - 1] ?? EFFECTS;
  const select = new StringSelectMenuBuilder()
    .setCustomId("filter:select")
    .setPlaceholder(t("FILTER_SELECT"))
    .addOptions(
      items.map((item) => ({
        label: `${item.label}${isActive(player, item.key) ? " ✓" : ""}`,
        description: item.description,
        value: item.key,
        emoji: item.emoji,
      })),
    );
  const components: FilterResponse["components"] = [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select)];
  const nav: ButtonBuilder[] = [];
  if (page > 1) nav.push(navButton(`filter:prev:${page - 1}`, "previous"));
  if (page < PAGES.length) nav.push(navButton(`filter:next:${page + 1}`, "next"));
  if (nav.length > 0) components.push(new ActionRowBuilder<ButtonBuilder>().addComponents(nav));
  return { embeds: [filterEmbed(player, page, t)], components };
}

// Undefined for a value that is not one of the options.
function applyFilter(player: Player, ctx: ActionContext, key: string): Promise<ActionResult> | undefined {
  if (isEqPreset(key)) return applyEqPreset(player, ctx, key);
  if (isEffectFilter(key)) return toggleFilter(player, ctx, key);
  return key === "reset" ? resetFilters(player, ctx) : undefined;
}

function filterLabel(key: string): string {
  return ALL_OPTIONS.find((option) => option.key === key)?.label ?? key;
}

export type FilterContext = ActionContext & { t: Translate };

export interface FilterInteraction extends Repliable {
  customId: string;
  // Only select menus carry values.
  values?: readonly string[];
  update(response: FilterResponse): Promise<unknown>;
}

function parsePage(param: string | undefined): number | undefined {
  const page = Number.parseInt(param ?? "", 10);
  return page >= 1 && page <= PAGES.length ? page : undefined;
}

async function selectFilter(interaction: FilterInteraction, player: Player, key: string, ctx: FilterContext): Promise<void> {
  const { t } = ctx;
  try {
    const result = await applyFilter(player, ctx, key);
    if (!result) return;
    const page = EQ_PRESETS.some((preset) => preset.key === key) ? 2 : 1;
    await interaction.update(buildFilterResponse(player, page, t));
    await interaction.followUp({ content: t(result.key, filterLabel(key)), flags: MessageFlags.Ephemeral });
  } catch (error) {
    logger.error("Error applying filter:", error);
    await replyEphemeral(interaction, t("GENERIC_ERROR"));
  }
}

// Runs once the player and voice checks have passed.
export async function runFilterAction(interaction: FilterInteraction, player: Player, ctx: FilterContext): Promise<void> {
  const [, action, param] = interaction.customId.split(":");
  if (action === "prev" || action === "next") {
    const page = parsePage(param);
    if (page !== undefined) await interaction.update(buildFilterResponse(player, page, ctx.t));
    return;
  }
  const key = interaction.values?.[0];
  if (action === "select" && key !== undefined) await selectFilter(interaction, player, key, ctx);
}

export const filterComponents: readonly ComponentHandler[] = [
  {
    prefix: "filter",
    async handle(interaction, ctx) {
      const player = await requirePlayer(interaction, ctx);
      if (!player || !(await requireSameVoice(interaction, player, ctx))) return;
      await runFilterAction(interaction, player, ctx);
    },
  },
];
