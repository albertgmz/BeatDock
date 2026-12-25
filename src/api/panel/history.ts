// The tracks the chosen server played.
import type { HistoryEntry } from "./data.js";
import { buildCover, byId, type Format, setText, swapChildren, trackLink } from "./dom.js";
import { videoIdOf } from "./listen.js";
import { authorText, element, type GuildView, safeUrl, titleText } from "./shared.js";

export const SOURCE_NAMES: Record<string, string> = { youtube: "YouTube", soundcloud: "SoundCloud", spotify: "Spotify" };
const AGO_UNITS = [["day", 86_400_000], ["hour", 3_600_000], ["minute", 60_000]] as const;

// The history keeps no picture, but YouTube's follow from the link.
export function thumbnailUrl(uri: string | null): string | null {
  const id = videoIdOf(uri);
  return id === null ? null : `https://i.ytimg.com/vi/${id}/mqdefault.jpg`;
}

export function agoText(ts: number, now: number, locale: string): string {
  const elapsed = Math.max(0, now - ts);
  const found = AGO_UNITS.find(([, ms]) => elapsed >= ms);
  if (!found) return new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(0, "second");
  return new Intl.RelativeTimeFormat(locale).format(-Math.floor(elapsed / found[1]), found[0]);
}

function buildMeta(entry: HistoryEntry, { t, formatAgo, formatDate }: Format): HTMLElement {
  const meta = element("span", "history-meta");
  const when = element("time", undefined, formatAgo(entry.playedAt));
  when.dateTime = new Date(entry.playedAt).toISOString();
  when.title = t("PANEL_PLAYED_AT", formatDate(entry.playedAt));
  const source = entry.source ? SOURCE_NAMES[entry.source] ?? entry.source : "";
  const from = [source, entry.autoplay ? t("PANEL_HISTORY_AUTOPLAY") : ""].filter(Boolean).join(" · ");
  meta.append(when, element("span", undefined, from));
  return meta;
}

export function buildHistoryRow(entry: HistoryEntry, focusKey: string, format: Format): HTMLLIElement {
  const { t } = format;
  const text = titleText(entry.title, t);
  const url = safeUrl(entry.uri, false);
  const title = element("strong", "clip", url === null ? text : undefined);
  title.dir = "auto";
  if (url !== null) {
    const link = trackLink(url, text);
    link.dataset.focusKey = focusKey;
    title.append(link);
  }
  const author = element("span", "clip", authorText(entry.author, t));
  author.dir = "auto";
  const words = element("span", "track-words");
  words.append(title, author);
  const item = element("li", "history-row");
  item.append(buildCover(thumbnailUrl(entry.uri)), words, buildMeta(entry, format));
  return item;
}

// entries is null until the server's history has loaded.
export function renderHistory(guild: GuildView | undefined, entries: HistoryEntry[] | null, format: Format): void {
  const { t } = format;
  setText(byId("history-context"), guild ? t("PANEL_HISTORY_FOR", guild.name) : "");
  swapChildren(byId("history-list"), (entries ?? []).map((entry, index) => buildHistoryRow(entry, `history:${index}`, format)));
  byId("history-empty").hidden = entries?.length !== 0;
}
