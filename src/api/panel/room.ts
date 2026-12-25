// One server: its record, its track and the people listening to it.
import { buildFace, byId, coverUrl, setText, showCover, showTitle, swapChildren, trackLink } from "./dom.js";
import { SOURCE_NAMES } from "./history.js";
import { hearing, type Listener, type Room } from "./live.js";
import { authorText, element, formatDuration, type GuildView, LOOP_LABEL_KEYS, type PlayerView, progressOf, safeUrl, type TrackView, type Translate } from "./shared.js";

export interface RoomProps {
  guild: GuildView | undefined;
  player: PlayerView | undefined;
  // Undefined while the server has no track.
  room: Room | undefined;
  queue: readonly TrackView[];
  elapsedMs: number;
  loaded: boolean;
}

function placeOf({ channelName, player }: Room, count: number, t: Translate): string {
  if (channelName === null) return t("PANEL_LISTENING_COUNT", count);
  return player.waiting ? t("PANEL_WAITING_IN", channelName) : t("PANEL_LISTENING_IN", count, channelName);
}

export function peopleText(room: Room, t: Translate): string {
  return placeOf(room, hearing(room).length, t);
}

export interface FactProps {
  player: PlayerView;
  room: Room | undefined;
  queue: readonly TrackView[];
  elapsedMs: number;
}

export interface Fact {
  label: string;
  value: string;
  url?: string | null;
}

// Null when something in the queue has no end.
export function timeLeft(player: PlayerView, queue: readonly TrackView[], elapsedMs: number): number | null {
  const now = progressOf(player, elapsedMs);
  if (!now || queue.some((track) => track.isStream)) return null;
  return queue.reduce((sum, track) => sum + track.durationMs, now.duration - now.position);
}

// The API gives the requester's id only, so the name is known while they are in the channel.
function requesterOf(track: TrackView, room: Room | undefined, autoplay: boolean, t: Translate): string | undefined {
  if (track.requesterId === null) return autoplay ? t("PANEL_HISTORY_AUTOPLAY") : undefined;
  return room?.listeners.find((listener) => listener.id === track.requesterId)?.name;
}

// What cannot be known is left out.
export function factsOf({ player, room, queue, elapsedMs }: FactProps, t: Translate): Fact[] {
  const { track } = player;
  if (!track) return [];
  const left = timeLeft(player, queue, elapsedMs);
  const facts: [string, string | null | undefined][] = [
    [t("PANEL_FACT_LENGTH"), track.isStream ? null : formatDuration(track.durationMs)],
    [t("PANEL_FACT_REQUESTER"), requesterOf(track, room, player.autoplay, t)],
    [t("PANEL_FACT_POSITION"), t("PANEL_FACT_POSITION_OF", 1, queue.length + 1)],
    [t("PANEL_FACT_LEFT"), left === null ? null : formatDuration(left)],
    [t("PANEL_VOLUME_LABEL"), t("PANEL_VOLUME_VALUE", player.volume)],
    [t("PANEL_FACT_LOOP"), t(LOOP_LABEL_KEYS[player.loop])],
    [t("PANEL_HISTORY_AUTOPLAY"), t(player.autoplay ? "PANEL_ON" : "PANEL_OFF")],
  ];
  const source = track.source ? SOURCE_NAMES[track.source] ?? track.source : null;
  return [
    ...(source ? [{ label: t("PANEL_FACT_SOURCE"), value: source, url: safeUrl(track.uri, false) }] : []),
    ...facts.flatMap(([label, value]) => (value ? [{ label, value }] : [])),
  ];
}

function buildFact({ label, value, url }: Fact): HTMLElement {
  const text = element("dd", undefined, url ? undefined : value);
  text.dir = "auto";
  if (url) {
    const link = trackLink(url, value);
    link.className = "fact-link";
    link.dataset.focusKey = "fact-source";
    text.append(link);
  }
  const fact = element("div");
  fact.append(element("dt", undefined, label), text);
  return fact;
}

function buildPerson(listener: Listener, t: Translate): HTMLLIElement {
  const face = buildFace(listener);
  face.ariaHidden = "true";
  const item = element("li", "person");
  item.append(face, element("span", undefined, listener.name));
  if (listener.deaf) item.append(element("span", "chip", t("PANEL_DEAFENED")));
  return item;
}

function showPeople(room: Room | undefined, t: Translate): void {
  byId("room-people").hidden = !room;
  if (!room) return;
  setText(byId("room-count"), peopleText(room, t));
  const names = byId("room-names");
  const look = JSON.stringify([t("PANEL_DEAFENED"), ...room.listeners]);
  if (names.dataset.look === look) return;
  names.dataset.look = look;
  names.replaceChildren(...room.listeners.map((listener) => buildPerson(listener, t)));
}

function showNothing(props: RoomProps, t: Translate): void {
  const { guild, loaded } = props;
  setText(byId("room-empty-title"), guild ? t("PANEL_ROOM_EMPTY", guild.name) : t("PANEL_NO_GUILDS"));
  setText(byId("room-empty-hint"), t(props.player ? "PANEL_ROOM_EMPTY_HINT" : "PANEL_ROOM_EMPTY_CHANNEL"));
  byId("room-empty").hidden = !loaded;
  byId("room-empty-hint").hidden = !guild;
}

export function renderRoom(props: RoomProps, t: Translate): void {
  const { player, room, queue, elapsedMs } = props;
  const track = player?.track;
  byId("room-now").hidden = !track;
  byId("room-empty").hidden = true;
  if (!track) return showNothing(props, t);
  const cover = coverUrl(track);
  byId("room-now").dataset.paused = String(player.paused || player.waiting);
  showCover(byId("room-cover"), cover);
  showCover(byId("room-label"), cover, "");
  showTitle(byId("room-title"), track, t, safeUrl(track.uri, false));
  setText(byId("room-author"), authorText(track.author, t));
  byId("room-live").hidden = !track.isStream;
  byId("room-paused").hidden = !player.paused;
  showPeople(room, t);
  swapChildren(byId("room-facts"), factsOf({ player, room, queue, elapsedMs }, t).map(buildFact));
}
