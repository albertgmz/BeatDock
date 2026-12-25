// One server: its record, its track and the people listening to it.
import { byId, coverUrl, setText, showCover, showFaces, showTitle } from "./dom.js";
import { hearing, type Listener, type Room } from "./live.js";
import { authorText, element, type GuildView, type PlayerView, safeUrl, type Translate } from "./shared.js";

const MAX_FACES = 8;

export interface RoomProps {
  guild: GuildView | undefined;
  player: PlayerView | undefined;
  // Undefined while the server has no track.
  room: Room | undefined;
  loaded: boolean;
}

// The API gives the requester's id only, so the name is known while they are in the channel.
export function peopleText(room: Room, t: Translate): string {
  const count = hearing(room).length;
  const requester = room.listeners.find((listener) => listener.id === room.player.track.requesterId);
  return [
    room.channelName === null ? t("PANEL_LISTENING_COUNT", count) : t("PANEL_LISTENING_IN", count, room.channelName),
    ...(requester ? [t("PANEL_REQUESTED_BY", requester.name)] : []),
  ].map((sentence) => `${sentence}.`).join(" ");
}

function buildName(listener: Listener, t: Translate): HTMLLIElement {
  const item = element("li", undefined, listener.name);
  if (listener.deaf) item.append(element("span", "chip", t("PANEL_DEAFENED")));
  return item;
}

function showPeople(room: Room | undefined, t: Translate): void {
  byId("room-people").hidden = !room;
  if (!room) return;
  showFaces(byId("room-faces"), room.listeners.slice(0, MAX_FACES));
  setText(byId("room-count"), peopleText(room, t));
  const names = byId("room-names");
  const look = JSON.stringify([t("PANEL_DEAFENED"), ...room.listeners.map(({ name, deaf }) => [name, deaf])]);
  if (names.dataset.look === look) return;
  names.dataset.look = look;
  names.replaceChildren(...room.listeners.map((listener) => buildName(listener, t)));
}

function showNothing(props: RoomProps, t: Translate): void {
  const { guild, loaded } = props;
  setText(byId("room-empty-title"), guild ? t("PANEL_ROOM_EMPTY", guild.name) : t("PANEL_NO_GUILDS"));
  setText(byId("room-empty-hint"), t(props.player ? "PANEL_ROOM_EMPTY_HINT" : "PANEL_ROOM_EMPTY_CHANNEL"));
  byId("room-empty").hidden = !loaded;
  byId("room-empty-hint").hidden = !guild;
}

export function renderRoom(props: RoomProps, t: Translate): void {
  const { player, room } = props;
  const track = player?.track;
  byId("room-now").hidden = !track;
  byId("room-empty").hidden = true;
  if (!track) return showNothing(props, t);
  const cover = coverUrl(track);
  byId("room-now").dataset.paused = String(player.paused);
  showCover(byId("room-cover"), cover);
  showCover(byId("room-label"), cover, "");
  showTitle(byId("room-title"), track, t, safeUrl(track.uri, false));
  setText(byId("room-author"), authorText(track.author, t));
  byId("room-live").hidden = !track.isStream;
  byId("room-paused").hidden = !player.paused;
  showPeople(room, t);
}
