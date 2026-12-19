// Track picker shared by /search and /queue. Select menus do not render markdown: labels stay raw.
import { StringSelectMenuBuilder } from "discord.js";
import { truncateText } from "./text.ts";

const MAX_OPTIONS = 25;

export interface TrackSelectOptions {
  customId: string;
  placeholder: string;
  startIndex?: number;
  valueFormatter?: (globalIndex: number) => string;
}

export function createTrackSelectMenu(
  tracks: readonly { info: { title?: string; author?: string } }[],
  { customId, placeholder, startIndex = 0, valueFormatter = (index) => `${index}` }: TrackSelectOptions,
): StringSelectMenuBuilder {
  const options = tracks.slice(0, MAX_OPTIONS).map((track, index) => {
    const globalIndex = startIndex + index;
    return {
      label: `${globalIndex + 1}. ${truncateText(track.info.title, 50)}`,
      description: truncateText(track.info.author, 50),
      value: valueFormatter(globalIndex),
      emoji: "▶️",
    };
  });
  return new StringSelectMenuBuilder().setCustomId(customId).setPlaceholder(placeholder).addOptions(options);
}
