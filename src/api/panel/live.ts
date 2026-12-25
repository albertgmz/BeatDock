// The Live view: what every server is playing right now, and who is listening.
import { byId, type Card, coverUrl, setText, showCover, showFaces, showTitle, syncCards } from "./dom.js";
import { buildEqualiser, countTo, tilt } from "./effects.js";
import { formatRoute } from "./route.js";
import {
  authorText,
  element,
  formatDuration,
  isRecord,
  parsePlayer,
  type PlayerView,
  progressOf,
  safeUrl,
  titleText,
  type TrackView,
  type Translate,
} from "./shared.js";

const MAX_FACES = 4;

export interface Listener {
  id: string;
  name: string;
  avatarUrl: string | null;
  deaf: boolean;
}

export interface Room {
  guildId: string;
  guildName: string;
  channelName: string | null;
  player: PlayerView & { track: TrackView };
  listeners: Listener[];
}

function parseListener(value: unknown): Listener[] {
  if (!isRecord(value) || typeof value.id !== "string" || typeof value.name !== "string") return [];
  const avatarUrl = typeof value.avatarUrl === "string" ? safeUrl(value.avatarUrl, true) : null;
  return [{ id: value.id, name: value.name, avatarUrl, deaf: value.deaf === true }];
}

function parseRoom(value: unknown): Room[] {
  if (!isRecord(value) || typeof value.guildId !== "string" || typeof value.guildName !== "string") return [];
  const player = parsePlayer(value);
  if (!player?.track) return [];
  return [
    {
      guildId: value.guildId,
      guildName: value.guildName,
      channelName: typeof value.channelName === "string" ? value.channelName : null,
      player: { ...player, track: player.track },
      listeners: Array.isArray(value.listeners) ? value.listeners.flatMap(parseListener) : [],
    },
  ];
}

export function parseLive(data: unknown): Room[] | null {
  return isRecord(data) && Array.isArray(data.rooms) ? data.rooms.flatMap(parseRoom) : null;
}

export function hearing(room: Room): Listener[] {
  return room.listeners.filter((listener) => !listener.deaf);
}

export function placeText(room: Room): string {
  return room.channelName === null ? room.guildName : `${room.guildName}, ${room.channelName}`;
}

function countText(room: Room, t: Translate): string {
  return room.player.waiting ? t("PANEL_WAITING") : t("PANEL_LISTENING_COUNT", hearing(room).length);
}

export function roomLabel(room: Room, t: Translate): string {
  const { track, paused } = room.player;
  return [
    `${placeText(room)}: ${titleText(track.title, t)}, ${authorText(track.author, t)}`,
    ...(track.isStream ? [t("PANEL_LIVE")] : []),
    ...(paused ? [t("PANEL_PAUSED")] : []),
    countText(room, t),
    t("PANEL_ROOM_OPEN"),
  ].join(". ");
}

export interface Feed {
  poll(): Promise<void>;
  cancel(): void;
}

// One request at a time. An answer that comes after cancel() is dropped, so it never shows after sign-out.
export function createFeed<T>(load: (signal: AbortSignal) => Promise<T>, receive: (value: T) => void): Feed {
  let current: AbortController | null = null;
  return {
    async poll() {
      if (current) return;
      const own = new AbortController();
      current = own;
      const value = await load(own.signal);
      if (current !== own) return;
      current = null;
      receive(value);
    },
    cancel() {
      current?.abort();
      current = null;
    },
  };
}

interface TileEntry {
  key: string;
  room: Room;
  fetchedAt: number;
}

interface Tile extends Card<TileEntry> {
  tick(now: number): void;
}

function tileParts() {
  const parts = {
    art: element("span", "cover tile-art"),
    place: element("span"),
    paused: element("span", "chip"),
    title: element("span", "tile-title"),
    author: element("span", "tile-author"),
    faces: element("span", "faces"),
    count: element("span"),
    time: element("span", "tile-time"),
    bar: element("span", "bar"),
  };
  parts.art.ariaHidden = "true";
  parts.faces.ariaHidden = "true";
  parts.author.dir = "auto";
  parts.bar.append(element("i"));
  return parts;
}

type TileParts = ReturnType<typeof tileParts>;

function buildTileLink(parts: TileParts): HTMLAnchorElement {
  const where = element("span", "tile-where");
  where.append(buildEqualiser(), parts.place, parts.paused);
  const foot = element("span", "tile-foot");
  foot.append(parts.faces, parts.count, parts.time);
  const words = element("span", "tile-words");
  words.append(where, parts.title, parts.author, foot, parts.bar);
  const link = element("a", "tile");
  link.append(parts.art, words);
  return link;
}

function showTime({ bar, time }: TileParts, { room, fetchedAt }: TileEntry, now: number, t: Translate): void {
  const progress = progressOf(room.player, now - fetchedAt);
  const live = room.player.track.isStream;
  bar.hidden = !progress;
  time.className = live ? "chip chip-live" : "tile-time";
  if (progress) bar.style.setProperty("--p", String(progress.position / progress.duration));
  if (live) setText(time, t("PANEL_LIVE"));
  else setText(time, progress ? `${formatDuration(progress.position)} / ${formatDuration(progress.duration)}` : "");
}

function buildTile(t: Translate): Tile {
  const parts = tileParts();
  const link = buildTileLink(parts);
  const node = element("li");
  node.append(link);
  tilt(node, link);
  let entry: TileEntry | null = null;
  return {
    node,
    update(next) {
      entry = next;
      const { room } = next;
      const { track, paused, waiting } = room.player;
      const heard = hearing(room);
      const label = roomLabel(room, t);
      link.href = formatRoute({ view: "room", guildId: room.guildId });
      link.dataset.paused = String(paused || waiting);
      if (link.ariaLabel !== label) link.ariaLabel = label;
      showCover(parts.art, coverUrl(track));
      setText(parts.place, placeText(room));
      parts.paused.hidden = !paused;
      setText(parts.paused, t("PANEL_PAUSED"));
      showTitle(parts.title, track, t);
      setText(parts.author, authorText(track.author, t));
      showFaces(parts.faces, heard.slice(0, MAX_FACES));
      setText(parts.count, countText(room, t));
      showTime(parts, next, Date.now(), t);
    },
    tick(now) {
      if (entry) showTime(parts, entry, now, t);
    },
  };
}

export function countListening(rooms: Room[] | null): number | null {
  return rooms?.reduce((sum, room) => sum + hearing(room).length, 0) ?? null;
}

export interface LiveView {
  // rooms is null until the first answer, so nothing is called quiet too early.
  render(rooms: Room[] | null, fetchedAt: number): void;
  tick(now: number): void;
}

export function createLiveView(t: Translate): LiveView {
  const [title, wall, empty] = [byId("live-title"), byId("wall"), byId("live-empty")];
  const tiles = new Map<string, Tile>();
  return {
    render(rooms, fetchedAt) {
      const active = document.activeElement;
      const hadFocus = wall.contains(active);
      const entries = (rooms ?? []).map((room) => ({ key: room.guildId, room, fetchedAt }));
      syncCards(wall, tiles, entries, () => buildTile(t));
      countTo(title, countListening(rooms), (count) => t(count === 1 ? "PANEL_LIVE_TITLE_ONE" : "PANEL_LIVE_TITLE", count));
      wall.hidden = entries.length === 0;
      empty.hidden = rooms?.length !== 0;
      if (hadFocus && !active?.isConnected) title.focus({ preventScroll: true });
    },
    tick(now) {
      for (const tile of tiles.values()) tile.tick(now);
    },
  };
}
