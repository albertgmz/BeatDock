// What was played in the last thirty days: the numbers of the API, grouped in the reader's own time zone, and their view.
import { buildCover, buildFace, byId, type Format, setText, swapChildren, trackLink } from "./dom.js";
import { countTo } from "./effects.js";
import { SOURCE_NAMES, thumbnailUrl } from "./history.js";
import { formatRoute, type Route } from "./route.js";
import { authorText, element, type GuildView, isRecord, numberOf, safeUrl, titleText } from "./shared.js";

const DAYS = 30;
const HOURS = 24;
const FRESH_MS = 60_000;

export interface HourPlays {
  start: number;
  plays: number;
}

export interface TrackPlays {
  title: string;
  author: string;
  uri: string | null;
  plays: number;
}

interface RequesterPlays {
  id: string;
  name: string | null;
  avatarUrl: string | null;
  plays: number;
}

export interface StatsView {
  since: number;
  plays: number;
  durationMs: number;
  tracks: TrackPlays[];
  artists: { author: string; plays: number }[];
  requesters: RequesterPlays[];
  sources: { source: string; plays: number }[];
  hours: HourPlays[];
}

const textOrNull = (value: unknown): string | null => (typeof value === "string" ? value : null);

function rowsOf<T>(value: unknown, read: (row: Record<string, unknown>, plays: number) => T | null): T[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((row: unknown) => {
    const parsed = isRecord(row) ? read(row, numberOf(row.plays)) : null;
    return parsed === null ? [] : [parsed];
  });
}

function readTrack(row: Record<string, unknown>, plays: number): TrackPlays | null {
  if (typeof row.title !== "string") return null;
  return { title: row.title, author: textOrNull(row.author) ?? "", uri: textOrNull(row.uri), plays };
}

function readRequester(row: Record<string, unknown>, plays: number): RequesterPlays | null {
  if (typeof row.id !== "string") return null;
  return { id: row.id, name: textOrNull(row.name), avatarUrl: safeUrl(textOrNull(row.avatarUrl), true), plays };
}

export function parseStats(data: unknown): StatsView | null {
  if (!isRecord(data) || typeof data.plays !== "number") return null;
  return {
    since: numberOf(data.since),
    plays: data.plays,
    durationMs: numberOf(data.durationMs),
    tracks: rowsOf(data.tracks, readTrack),
    artists: rowsOf(data.artists, ({ author }, plays) => (typeof author === "string" ? { author, plays } : null)),
    requesters: rowsOf(data.requesters, readRequester),
    sources: rowsOf(data.sources, ({ source }, plays) => (typeof source === "string" ? { source, plays } : null)),
    hours: rowsOf(data.hours, ({ start }, plays) => (typeof start === "number" ? { start, plays } : null)),
  };
}

// The last thirty days, today last. A day can have 23 or 25 hours, so the calendar counts them.
export function playsByDay(hours: readonly HourPlays[], now: number): HourPlays[] {
  const today = new Date(now);
  const days = Array.from({ length: DAYS }, (_, index) => ({
    start: new Date(today.getFullYear(), today.getMonth(), today.getDate() - (DAYS - 1 - index)).getTime(),
    plays: 0,
  }));
  for (const { start, plays } of hours) {
    const day = days.findLast((candidate) => candidate.start <= start);
    if (day) day.plays += plays;
  }
  return days;
}

export function playsByHour(hours: readonly HourPlays[]): number[] {
  const totals = Array.from({ length: HOURS }, () => 0);
  for (const { start, plays } of hours) {
    const hour = new Date(start).getHours();
    totals[hour] = (totals[hour] ?? 0) + plays;
  }
  return totals;
}

// stats is null when they could not be loaded.
export interface StatsEntry {
  stats: StatsView | null;
}

export interface StatsCache {
  // What is known of these servers; undefined while it loads for the first time.
  want(key: string, now: number): StatsEntry | undefined;
  clear(): void;
}

export function createStatsCache(load: (key: string) => Promise<StatsView | null>, onChange: () => void): StatsCache {
  let known = new Map<string, StatsEntry>();
  let askedAt = new Map<string, number>();

  async function ask(key: string): Promise<void> {
    const own = known;
    const stats = await load(key);
    if (own !== known) return;
    known.set(key, { stats: stats ?? known.get(key)?.stats ?? null });
    onChange();
  }

  return {
    want(key, now) {
      if (now - (askedAt.get(key) ?? -Infinity) >= FRESH_MS) {
        askedAt.set(key, now);
        void ask(key);
      }
      return known.get(key);
    },
    clear() {
      known = new Map();
      askedAt = new Map();
    },
  };
}

export const hoursOfMusic = (stats: StatsView): number => Math.round(stats.durationMs / 3_600_000);

interface Rank {
  key: string;
  picture: HTMLElement | null;
  name: string;
  url?: string | null;
  sub?: string;
  plays: number;
}

function buildRank(rank: Rank, most: number, { t, formatNumber }: Format): HTMLLIElement {
  const name = element("strong", "clip", rank.url ? undefined : rank.name);
  name.dir = "auto";
  if (rank.url) {
    const link = trackLink(rank.url, rank.name);
    link.dataset.focusKey = rank.key;
    name.append(link);
  }
  const words = element("span", "track-words");
  words.append(name);
  if (rank.sub !== undefined) {
    const sub = element("span", "clip", rank.sub);
    sub.dir = "auto";
    words.append(sub);
  }
  const plays = element("span", "rank-plays num");
  const count = element("span", undefined, formatNumber(rank.plays));
  count.ariaHidden = "true";
  plays.append(count, element("span", "sr-only", t("PANEL_PLAYS", formatNumber(rank.plays))));
  const item = element("li", "rank");
  item.style.setProperty("--p", String(rank.plays / most));
  item.append(...(rank.picture ? [rank.picture] : []), words, plays);
  return item;
}

function showRanks(list: HTMLElement, ranks: Rank[], format: Format): void {
  const most = Math.max(1, ...ranks.map((rank) => rank.plays));
  swapChildren(list, ranks.map((rank) => buildRank(rank, most, format)));
}

export function showTopTracks(list: HTMLElement, tracks: TrackPlays[], format: Format): void {
  const ranks = tracks.map(({ title, author, uri, plays }, index) => ({
    key: `${list.id}:${index}`,
    picture: buildCover(thumbnailUrl(uri)),
    name: titleText(title, format.t),
    url: safeUrl(uri, false),
    sub: authorText(author, format.t),
    plays,
  }));
  showRanks(list, ranks, format);
}

interface Bar {
  label: string;
  plays: number;
}

// One picture for a screen reader, whose text has every bar that is not empty.
function showChart(name: "days" | "hours", bars: Bar[], ticks: string[], { t, formatNumber }: Format): void {
  const chart = byId(`${name}-chart`);
  const look = JSON.stringify([bars, t("PANEL_PLAYS")]);
  if (chart.dataset.look === look) return;
  chart.dataset.look = look;
  const most = Math.max(...bars.map((bar) => bar.plays));
  const describe = ({ label, plays }: Bar): string => `${label}: ${formatNumber(plays)}`;
  const peak = bars.find((bar) => bar.plays === most);
  setText(byId(`${name}-peak`), peak && most > 0 ? t("PANEL_STATS_PEAK", peak.label, formatNumber(most)) : "");
  chart.ariaLabel = bars.filter((bar) => bar.plays > 0).map(describe).join(", ");
  chart.replaceChildren(
    ...bars.map((bar) => {
      const node = element("i");
      node.title = describe(bar);
      node.dataset.peak = String(bar === peak);
      node.style.setProperty("--p", String(bar.plays / Math.max(1, most)));
      return node;
    }),
  );
  byId(`${name}-axis`).replaceChildren(...ticks.map((tick) => element("span", undefined, tick)));
}

function showCharts(stats: StatsView, now: number, format: Format): void {
  const { formatDay, formatHour } = format;
  const days = playsByDay(stats.hours, now).map(({ start, plays }) => ({ label: formatDay(start), plays }));
  showChart("days", days, [0, 10, 20, DAYS - 1].map((index) => days[index]?.label ?? ""), format);
  const hours = playsByHour(stats.hours).map((plays, hour) => ({ label: formatHour(hour), plays }));
  showChart("hours", hours, [0, 6, 12, 18].map((hour) => formatHour(hour)), format);
}

function showPeople(stats: StatsView, format: Format): void {
  const ranks = stats.requesters.map(({ id, name, avatarUrl, plays }) => {
    const face = buildFace({ id, name: name ?? "", avatarUrl, deaf: false });
    face.ariaHidden = "true";
    return { key: id, picture: face, name: name ?? format.t("PANEL_UNKNOWN_PERSON"), plays };
  });
  showRanks(byId("stats-people"), ranks, format);
  byId("stats-people-block").hidden = ranks.length === 0;
}

export function showNumbers(prefix: "home" | "stats", stats: StatsView | null, now: number, { formatNumber }: Format): void {
  countTo(byId(`${prefix}-today`), stats && (playsByDay(stats.hours, now).at(-1)?.plays ?? 0), formatNumber);
  countTo(byId(`${prefix}-plays`), stats?.plays ?? null, formatNumber);
  countTo(byId(`${prefix}-hours`), stats && hoursOfMusic(stats), formatNumber);
}

export interface StatsProps {
  route: Route;
  guild: GuildView | undefined;
  entry: StatsEntry | undefined;
  now: number;
}

function renderScope({ route, guild }: StatsProps): void {
  const [one, all] = [byId<HTMLAnchorElement>("stats-one"), byId<HTMLAnchorElement>("stats-all")];
  one.href = formatRoute({ view: "stats", guildId: route.guildId });
  all.href = formatRoute({ view: "totals", guildId: route.guildId });
  setText(one, guild?.name ?? "");
  one.hidden = !guild;
  const current = route.view === "totals" ? all : one;
  for (const link of [one, all]) {
    if (link === current) link.setAttribute("aria-current", "true");
    else link.removeAttribute("aria-current");
  }
}

function statusKey(entry: StatsEntry | undefined): string {
  if (!entry) return "PANEL_LOADING";
  return entry.stats ? "PANEL_STATS_EMPTY" : "PANEL_STATS_FAILED";
}

export function renderStats(props: StatsProps, format: Format): void {
  const { entry, now } = props;
  const stats = entry?.stats ?? null;
  renderScope(props);
  const empty = !stats || stats.plays === 0;
  byId("stats-empty").hidden = !empty;
  byId("stats-body").hidden = empty;
  setText(byId("stats-empty-text"), format.t(statusKey(entry)));
  if (empty) return;
  showNumbers("stats", stats, now, format);
  showCharts(stats, now, format);
  showTopTracks(byId("stats-tracks"), stats.tracks, format);
  showRanks(byId("stats-artists"), stats.artists.map(({ author, plays }) => ({ key: author, picture: null, name: authorText(author, format.t), plays })), format);
  showRanks(byId("stats-sources"), stats.sources.map(({ source, plays }) => ({ key: source, picture: null, name: SOURCE_NAMES[source] ?? source, plays })), format);
  showPeople(stats, format);
}
