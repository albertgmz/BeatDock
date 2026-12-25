// The Live view: what every server is playing right now, and who is listening.
import { buildEqualiser, revealTitle, splitTitle, tilt } from "./effects.js";
import {
  authorText,
  buildGuildIcon,
  element,
  formatDuration,
  type GuildView,
  isRecord,
  parsePlayer,
  picture,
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

export function roomLabel(room: Room, t: Translate): string {
  const { track, paused } = room.player;
  return [
    `${placeText(room)}: ${titleText(track.title, t)}, ${authorText(track.author, t)}`,
    ...(track.isStream ? [t("PANEL_LIVE")] : []),
    ...(paused ? [t("PANEL_PAUSED")] : []),
    t("PANEL_LISTENING_COUNT", hearing(room).length),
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

export function coverUrl(track: TrackView | null): string | null {
  return safeUrl(track?.artworkUrl, true);
}

export function buildWash(url: string | null): HTMLImageElement | null {
  return picture(url, "wash");
}

// The cover lies over a note, which stays visible when there is no cover or it does not load.
export function buildCover(url: string | null, className: string): HTMLElement {
  const cover = element("span", className, "♫");
  cover.ariaHidden = "true";
  cover.append(picture(url) ?? "");
  return cover;
}

export function buildRecord(url: string | null): HTMLElement {
  const record = element("span", "disc");
  record.ariaHidden = "true";
  const vinyl = element("span", "vinyl");
  vinyl.append(picture(url) ?? "");
  record.append(buildCover(url, "sleeve"), vinyl);
  return record;
}

export function buildAvatar(listener: Listener): HTMLElement {
  const face = element("span", "avatar", listener.name.trim().charAt(0).toUpperCase());
  face.ariaHidden = "true";
  face.append(picture(listener.avatarUrl) ?? "");
  return face;
}

function setText(node: HTMLElement, text: string): void {
  if (node.textContent !== text) node.textContent = text;
}

interface Card<T> {
  node: HTMLElement;
  update(value: T): void;
}

// Cards stay in the page and are updated in place, so a poll never takes the focus or restarts an animation.
function syncCards<T extends { key: string }, C extends Card<T>>(list: HTMLElement, cards: Map<string, C>, values: T[], build: (key: string) => C): void {
  const keys = new Set(values.map((value) => value.key));
  for (const [key, card] of cards) {
    if (keys.has(key)) continue;
    card.node.remove();
    cards.delete(key);
  }
  values.forEach((value, index) => {
    const card = cards.get(value.key) ?? build(value.key);
    cards.set(value.key, card);
    card.update(value);
    const current = list.children[index] ?? null;
    if (current !== card.node) list.insertBefore(card.node, current);
  });
}

interface RoomEntry {
  key: string;
  room: Room;
  fetchedAt: number;
}

interface RoomCard extends Card<RoomEntry> {
  tick(now: number): void;
}

function roomParts() {
  const parts = {
    art: element("span", "art"),
    place: element("span", "place"),
    paused: element("span", "chip chip-paused"),
    title: element("span", "room-title"),
    author: element("span", "track-author"),
    bar: element("span", "bar"),
    faces: element("span", "faces"),
    count: element("span"),
    time: element("span", "room-time"),
  };
  parts.bar.append(element("i"));
  return parts;
}

type RoomParts = ReturnType<typeof roomParts>;

function buildRoomButton(parts: RoomParts, onOpen: () => void): HTMLButtonElement {
  const button = element("button", "room");
  button.type = "button";
  button.addEventListener("click", onOpen);
  const where = element("span", "where");
  where.append(buildEqualiser(), parts.place, parts.paused);
  const words = element("span", "room-words");
  words.append(parts.title, parts.author);
  const people = element("span", "people");
  people.append(parts.faces, parts.count);
  const foot = element("span", "foot");
  foot.append(people, parts.time);
  button.append(parts.art, where, words, parts.bar, foot);
  return button;
}

function showTime({ bar, time }: RoomParts, { room, fetchedAt }: RoomEntry, now: number): void {
  const progress = progressOf(room.player, now - fetchedAt);
  bar.hidden = !progress;
  time.hidden = !progress && !room.player.track.isStream;
  if (!progress) return;
  bar.style.setProperty("--p", String(progress.position / progress.duration));
  setText(time, `${formatDuration(progress.position)} / ${formatDuration(progress.duration)}`);
}

function showTrack(parts: RoomParts, { track }: Room["player"], t: Translate): void {
  const cover = coverUrl(track);
  if (parts.art.dataset.cover !== (cover ?? "")) {
    parts.art.dataset.cover = cover ?? "";
    parts.art.replaceChildren(buildWash(cover) ?? "", buildRecord(cover));
  }
  const title = titleText(track.title, t);
  if (parts.title.dataset.title !== title) {
    parts.title.dataset.title = title;
    splitTitle(parts.title, title);
    revealTitle(parts.title);
  }
  setText(parts.author, authorText(track.author, t));
  parts.time.className = track.isStream ? "chip chip-live" : "room-time";
  if (track.isStream) setText(parts.time, t("PANEL_LIVE"));
}

function showPeople(parts: RoomParts, listeners: Listener[], t: Translate): void {
  const shown = listeners.slice(0, MAX_FACES);
  const faces = JSON.stringify(shown);
  if (parts.faces.dataset.faces !== faces) {
    parts.faces.dataset.faces = faces;
    parts.faces.replaceChildren(...shown.map(buildAvatar));
  }
  setText(parts.count, t("PANEL_LISTENING_COUNT", listeners.length));
}

function buildRoomCard(guildId: string, handlers: LiveHandlers): RoomCard {
  const { t } = handlers;
  const parts = roomParts();
  const button = buildRoomButton(parts, () => handlers.onOpen(guildId));
  const node = element("li");
  node.append(button);
  tilt(node, button);
  let entry: RoomEntry | null = null;
  return {
    node,
    update(next) {
      entry = next;
      const { room } = next;
      button.dataset.paused = String(room.player.paused);
      const label = roomLabel(room, t);
      if (button.ariaLabel !== label) button.ariaLabel = label;
      setText(parts.place, placeText(room));
      parts.paused.hidden = !room.player.paused;
      setText(parts.paused, t("PANEL_PAUSED"));
      showTrack(parts, room.player, t);
      showPeople(parts, hearing(room), t);
      showTime(parts, next, Date.now());
    },
    tick(now) {
      if (entry) showTime(parts, entry, now);
    },
  };
}

interface QuietEntry {
  key: string;
  guild: GuildView;
}

function buildQuietCard(guildId: string, handlers: LiveHandlers): Card<QuietEntry> {
  const { t } = handlers;
  const node = element("li", "guild-item fx");
  const icon = element("div");
  const info = element("div", "guild-info");
  const name = element("strong", "guild-name");
  const badge = element("span", "chip guild-badge");
  const button = element("button", "btn");
  button.type = "button";
  button.addEventListener("click", () => handlers.onPlay(guildId));
  info.append(name, badge);
  node.append(icon, info, button);
  return {
    node,
    update({ guild }) {
      const look = `${guild.iconUrl ?? ""} ${guild.name}`;
      if (icon.dataset.look !== look) {
        icon.dataset.look = look;
        icon.replaceChildren(buildGuildIcon(guild));
      }
      setText(name, guild.name);
      setText(badge, t("PANEL_GUILD_IDLE"));
      setText(button, t("PANEL_LIVE_PLAY"));
      button.ariaLabel = `${t("PANEL_LIVE_PLAY")}: ${guild.name}`;
    },
  };
}

export interface LiveNodes {
  title: HTMLElement;
  rooms: HTMLElement;
  empty: HTMLElement;
  quietSection: HTMLElement;
  quiet: HTMLElement;
}

export interface LiveHandlers {
  t: Translate;
  onOpen(guildId: string): void;
  onPlay(guildId: string): void;
}

export interface LiveView {
  // rooms is null until the first answer, so nothing is called quiet too early.
  render(rooms: Room[] | null, fetchedAt: number, guilds: GuildView[]): void;
  tick(now: number): void;
}

export function createLiveView(nodes: LiveNodes, handlers: LiveHandlers): LiveView {
  const roomCards = new Map<string, RoomCard>();
  const quietCards = new Map<string, Card<QuietEntry>>();
  return {
    render(rooms, fetchedAt, guilds) {
      const active = document.activeElement;
      const hadFocus = nodes.rooms.contains(active) || nodes.quiet.contains(active);
      const playing = new Set(rooms?.map((room) => room.guildId));
      const quiet = rooms ? guilds.filter((guild) => !playing.has(guild.id)) : [];
      const entries = (rooms ?? []).map((room) => ({ key: room.guildId, room, fetchedAt }));
      syncCards(nodes.rooms, roomCards, entries, (key) => buildRoomCard(key, handlers));
      syncCards(nodes.quiet, quietCards, quiet.map((guild) => ({ key: guild.id, guild })), (key) => buildQuietCard(key, handlers));
      nodes.empty.hidden = rooms?.length !== 0;
      nodes.quietSection.hidden = quiet.length === 0;
      if (hadFocus && !active?.isConnected) nodes.title.focus({ preventScroll: true });
    },
    tick(now) {
      for (const card of roomCards.values()) card.tick(now);
    },
  };
}
