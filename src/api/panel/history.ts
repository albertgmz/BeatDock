// The tracks the chosen server played.
import type { HistoryEntry } from "./data.js";
import { buildCover, byId, type Format, setText, swapChildren, trackLink } from "./dom.js";
import { authorText, element, type GuildView, safeUrl, titleText } from "./shared.js";

function buildItem(entry: HistoryEntry, index: number, { t, formatDate }: Format): HTMLLIElement {
  const text = titleText(entry.title, t);
  const url = safeUrl(entry.uri, false);
  const title = element("strong", "clip", url === null ? text : undefined);
  title.dir = "auto";
  if (url !== null) {
    const link = trackLink(url, text);
    link.dataset.focusKey = `history:${index}`;
    title.append(link);
  }
  const author = element("span", "clip", authorText(entry.author, t));
  author.dir = "auto";
  const words = element("span", "track-words");
  words.append(title, author);
  const meta = element("span", "history-meta");
  if (entry.source) meta.append(element("span", "chip", entry.source));
  if (entry.autoplay) meta.append(element("span", "chip", t("PANEL_HISTORY_AUTOPLAY")));
  meta.append(element("span", undefined, t("PANEL_PLAYED_AT", formatDate(entry.playedAt))));
  const item = element("li", "history-row");
  item.append(buildCover(null), words, meta);
  return item;
}

// entries is null until the server's history has loaded.
export function renderHistory(guild: GuildView | undefined, entries: HistoryEntry[] | null, format: Format): void {
  const { t } = format;
  setText(byId("history-context"), guild ? t("PANEL_HISTORY_FOR", guild.name) : "");
  swapChildren(byId("history-list"), (entries ?? []).map((entry, index) => buildItem(entry, index, format)));
  byId("history-empty").hidden = entries?.length !== 0;
}
