// The /filter panel: effects on page 1, EQ presets on page 2, toggled from a select menu.
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, MessageFlags, StringSelectMenuBuilder } from "discord.js";
import { type EQBand, EQList, type FilterManager, type Player, type PlayerFilters } from "lavalink-client";
import { type Repliable, replyEphemeral, requirePlayer, requireSameVoice } from "../discord/guards.ts";
import type { Translate } from "../discord/text.ts";
import { logger } from "../logger.ts";
import type { ComponentHandler } from "./index.ts";

interface FilterOption {
  key: string;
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

// The "bassboost" effect is an EQ preset too: picking any preset replaces the previous one.
const EQ_BANDS: ReadonlyMap<string, EQBand[]> = new Map([
  ["bassboost", EQList.BassboostMedium],
  ["bassboost_low", EQList.BassboostLow],
  ["bassboost_high", EQList.BassboostHigh],
  ["rock", EQList.Rock],
  ["pop", EQList.Pop],
  ["electronic", EQList.Electronic],
  ["gaming", EQList.Gaming],
  ["classic", EQList.Classic],
  ["fullsound", EQList.FullSound],
  ["bettermusic", EQList.BetterMusic],
]);

type EffectFlag = "nightcore" | "vaporwave" | "rotation" | "karaoke" | "tremolo" | "vibrato" | "lowPass";

interface EffectToggle {
  flag: EffectFlag;
  toggle(fm: FilterManager): Promise<unknown>;
}

const EFFECT_TOGGLES: ReadonlyMap<string, EffectToggle> = new Map<string, EffectToggle>([
  ["nightcore", { flag: "nightcore", toggle: (fm) => fm.toggleNightcore() }],
  ["vaporwave", { flag: "vaporwave", toggle: (fm) => fm.toggleVaporwave() }],
  ["8d", { flag: "rotation", toggle: (fm) => fm.toggleRotation(0.2) }],
  ["karaoke", { flag: "karaoke", toggle: (fm) => fm.toggleKaraoke() }],
  ["tremolo", { flag: "tremolo", toggle: (fm) => fm.toggleTremolo() }],
  ["vibrato", { flag: "vibrato", toggle: (fm) => fm.toggleVibrato() }],
  ["lowpass", { flag: "lowPass", toggle: (fm) => fm.toggleLowPass() }],
]);

// Player custom data, so the choice lives and dies with the player.
const EQ_PRESET_KEY = "activeEqPreset";

export interface FilterView {
  filterManager: { filters: Pick<PlayerFilters, EffectFlag> };
  getData<T>(key: string): T;
}

function activeEqPreset(player: FilterView): string | undefined {
  const value = player.getData<unknown>(EQ_PRESET_KEY);
  return typeof value === "string" ? value : undefined;
}

function isFilterActive(player: FilterView, key: string): boolean {
  if (EQ_BANDS.has(key)) return activeEqPreset(player) === key;
  const effect = EFFECT_TOGGLES.get(key);
  return effect ? player.filterManager.filters[effect.flag] : false;
}

export interface FilterResponse {
  embeds: EmbedBuilder[];
  components: (ActionRowBuilder<StringSelectMenuBuilder> | ActionRowBuilder<ButtonBuilder>)[];
}

function navButton(customId: string, emoji: string): ButtonBuilder {
  return new ButtonBuilder().setCustomId(customId).setEmoji(emoji).setStyle(ButtonStyle.Secondary);
}

function filterEmbed(player: FilterView, page: number, t: Translate): EmbedBuilder {
  const active = ALL_OPTIONS.filter((option) => option.key !== "reset" && isFilterActive(player, option.key)).map((option) => option.label);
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
        label: `${item.label}${isFilterActive(player, item.key) ? " ✓" : ""}`,
        description: item.description,
        value: item.key,
        emoji: item.emoji,
      })),
    );
  const components: FilterResponse["components"] = [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select)];
  const nav: ButtonBuilder[] = [];
  if (page > 1) nav.push(navButton(`filter:prev:${page - 1}`, "⬅️"));
  if (page < PAGES.length) nav.push(navButton(`filter:next:${page + 1}`, "➡️"));
  if (nav.length > 0) components.push(new ActionRowBuilder<ButtonBuilder>().addComponents(nav));
  return { embeds: [filterEmbed(player, page, t)], components };
}

async function applyEqPreset(player: Player, key: string, bands: EQBand[]): Promise<boolean> {
  if (activeEqPreset(player) === key) {
    await player.filterManager.clearEQ();
    player.deleteData(EQ_PRESET_KEY);
    return false;
  }
  await player.filterManager.setEQ(bands);
  player.setData(EQ_PRESET_KEY, key);
  return true;
}

// Toggles the filter and returns whether it is now on.
async function applyFilter(player: Player, key: string): Promise<boolean> {
  const bands = EQ_BANDS.get(key);
  if (bands) return applyEqPreset(player, key, bands);
  const effect = EFFECT_TOGGLES.get(key);
  if (effect) {
    await effect.toggle(player.filterManager);
    return player.filterManager.filters[effect.flag];
  }
  if (key === "reset") {
    await player.filterManager.resetFilters();
    player.deleteData(EQ_PRESET_KEY);
  }
  return false;
}

function filterLabel(key: string): string {
  return ALL_OPTIONS.find((option) => option.key === key)?.label ?? key;
}

function resultMessage(key: string, enabled: boolean, t: Translate): string {
  if (key === "reset") return t("FILTER_RESET");
  return t(enabled ? "FILTER_APPLIED" : "FILTER_REMOVED", filterLabel(key));
}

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

async function selectFilter(interaction: FilterInteraction, player: Player, key: string, t: Translate): Promise<void> {
  try {
    const enabled = await applyFilter(player, key);
    const page = EQ_PRESETS.some((preset) => preset.key === key) ? 2 : 1;
    await interaction.update(buildFilterResponse(player, page, t));
    await interaction.followUp({ content: resultMessage(key, enabled, t), flags: MessageFlags.Ephemeral });
  } catch (error) {
    logger.error("Error applying filter:", error);
    await replyEphemeral(interaction, t("GENERIC_ERROR"));
  }
}

// Runs once the player and voice checks have passed.
export async function runFilterAction(interaction: FilterInteraction, player: Player, t: Translate): Promise<void> {
  const [, action, param] = interaction.customId.split(":");
  if (action === "prev" || action === "next") {
    const page = parsePage(param);
    if (page !== undefined) await interaction.update(buildFilterResponse(player, page, t));
    return;
  }
  const key = interaction.values?.[0];
  if (action === "select" && key !== undefined) await selectFilter(interaction, player, key, t);
}

export const filterComponents: readonly ComponentHandler[] = [
  {
    prefix: "filter",
    async handle(interaction, ctx) {
      const player = await requirePlayer(interaction, ctx);
      if (!player || !(await requireSameVoice(interaction, player, ctx))) return;
      await runFilterAction(interaction, player, ctx.t);
    },
  },
];
