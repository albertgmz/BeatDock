// What plays next in the chosen server. Each row is a button that jumps to its track.
import { buildCover, byId, coverUrl, swapChildren } from "./dom.js";
import { authorText, element, formatDuration, titleText, type TrackView, type Translate } from "./shared.js";

export interface QueueProps {
  guildId: string | null;
  tracks: TrackView[];
}

function buildRow(track: TrackView, focusKey: string, label: string, t: Translate): HTMLButtonElement {
  const row = element("button", "track-row");
  row.type = "button";
  row.dataset.focusKey = focusKey;
  row.title = label;
  const [title, author] = [element("strong", "clip", titleText(track.title, t)), element("span", "clip", authorText(track.author, t))];
  title.dir = "auto";
  author.dir = "auto";
  const words = element("span", "track-words");
  words.append(title, author);
  row.ariaLabel = `${label}: ${title.textContent}, ${author.textContent}`;
  row.append(buildCover(coverUrl(track)), words, element("span", "track-time", track.isStream ? t("PANEL_LIVE") : formatDuration(track.durationMs)));
  return row;
}

export function renderQueue({ guildId, tracks }: QueueProps, t: Translate, onJump: (guildId: string, index: number) => void): void {
  const list = byId("queue-list");
  const rows = tracks.map((track, index) => {
    const row = buildRow(track, `queue:${guildId}:${index}`, t("PANEL_JUMP_LABEL", index + 1), t);
    if (guildId !== null) row.addEventListener("click", () => onJump(guildId, index));
    const item = element("li");
    item.append(row);
    return item;
  });
  // Rows hold their server in the listener, so another server never keeps them.
  if (list.dataset.guild !== (guildId ?? "")) list.replaceChildren();
  list.dataset.guild = guildId ?? "";
  swapChildren(list, rows);
  byId("queue-empty").hidden = tracks.length > 0;
  byId<HTMLButtonElement>("clear-btn").disabled = tracks.length === 0;
}
