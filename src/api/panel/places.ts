// Every server with its voice channels: who is in each, where the bot is, and where the next song can go.
import { type ChannelView, parseChannel } from "./data.js";
import { byId, type Card, coverUrl, initial, setText, showCover, showFaces, syncCards } from "./dom.js";
import { buildEqualiser } from "./effects.js";
import { createFeed, type Listener, parseListener } from "./live.js";
import { element, isRecord, numberOf, type PlayerView, safeUrl, titleText, type Translate } from "./shared.js";

const POLL_MS = 3000;
const MAX_FACES = 5;

export interface PlaceChannel extends ChannelView {
  people: Listener[];
}

export interface Place {
  guildId: string;
  guildName: string;
  iconUrl: string | null;
  members: number;
  playerChannelId: string | null;
  channels: PlaceChannel[];
}

export type ChannelState = "bot" | "chosen" | "open" | "full" | "closed";

function parsePlaceChannel(value: unknown): PlaceChannel[] {
  const channel = parseChannel(value);
  if (!channel || !isRecord(value)) return [];
  return [{ ...channel, people: Array.isArray(value.people) ? value.people.flatMap(parseListener) : [] }];
}

function parsePlace(value: unknown): Place[] {
  if (!isRecord(value) || typeof value.guildId !== "string" || typeof value.guildName !== "string") return [];
  return [
    {
      guildId: value.guildId,
      guildName: value.guildName,
      iconUrl: typeof value.iconUrl === "string" ? safeUrl(value.iconUrl, true) : null,
      members: numberOf(value.members),
      playerChannelId: typeof value.playerChannelId === "string" ? value.playerChannelId : null,
      channels: Array.isArray(value.channels) ? value.channels.flatMap(parsePlaceChannel) : [],
    },
  ];
}

export function parsePlaces(data: unknown): Place[] | null {
  return isRecord(data) && Array.isArray(data.servers) ? data.servers.flatMap(parsePlace) : null;
}

export function channelState(place: Place, channel: PlaceChannel, chosenId: string | null): ChannelState {
  if (place.playerChannelId === channel.id) return "bot";
  if (!channel.joinable) return channel.full ? "full" : "closed";
  // A bot with a player stays in its channel, so no other one is next.
  return place.playerChannelId === null && channel.id === chosenId ? "chosen" : "open";
}

const STATE_KEYS: Record<Exclude<ChannelState, "open">, string> = {
  bot: "PANEL_PLACE_BOT",
  chosen: "PANEL_PLACE_CHOSEN",
  full: "PANEL_VOICE_FULL",
  closed: "PANEL_VOICE_NO_PERMISSION",
};

interface ChannelEntry {
  key: string;
  place: Place;
  channel: PlaceChannel;
  state: ChannelState;
}

// channelId is null for the server alone.
type Choose = (guildId: string, channelId: string | null) => void;

const canChoose = ({ place, state }: ChannelEntry): boolean => state === "bot" || (place.playerChannelId === null && (state === "open" || state === "chosen"));

function buildChannel(t: Translate, choose: Choose): Card<ChannelEntry> {
  const button = element("button", "place-channel");
  button.type = "button";
  const [name, chip, faces, people] = [element("strong", "clip"), element("span", "chip"), element("span", "faces"), element("span", "clip place-people")];
  faces.ariaHidden = "true";
  button.append(name, chip, faces, people);
  const node = element("li");
  node.append(button);
  let entry: ChannelEntry | null = null;
  button.addEventListener("click", () => {
    if (entry && canChoose(entry)) choose(entry.place.guildId, entry.state === "bot" ? null : entry.channel.id);
  });
  return {
    node,
    update(next) {
      entry = next;
      const { channel, state } = next;
      button.dataset.state = state;
      // Not the disabled attribute: a poll must not take the focus from the button.
      button.ariaDisabled = String(!canChoose(next));
      setText(name, channel.name);
      chip.hidden = state === "open";
      setText(chip, state === "open" ? "" : t(STATE_KEYS[state]));
      showFaces(faces, channel.people.slice(0, MAX_FACES));
      setText(people, channel.people.map((person) => (person.deaf ? `${person.name} (${t("PANEL_DEAFENED")})` : person.name)).join(", "));
    },
  };
}

interface PlaceEntry {
  key: string;
  place: Place;
  player: PlayerView | undefined;
  current: boolean;
  chosenId: string | null;
}

function placeSub({ place, player }: PlaceEntry, t: Translate): string {
  return player?.track ? titleText(player.track.title, t) : t("PANEL_PLACE_MEMBERS", place.members);
}

export function noteOf({ playerChannelId, channels }: Place, t: Translate): string {
  if (playerChannelId === null) return channels.length === 0 ? t("PANEL_VOICE_NONE") : "";
  const channel = channels.find((item) => item.id === playerChannelId);
  // A stage channel, or one the bot can no longer see.
  if (!channel) return t("PANEL_PLACE_STAYS_ELSEWHERE");
  return channels.length > 1 ? t("PANEL_PLACE_STAYS", channel.name) : "";
}

function buildPlace(t: Translate, choose: Choose): Card<PlaceEntry> {
  const head = element("button", "place-head");
  head.type = "button";
  const [cover, name, sub, bars] = [element("span", "cover"), element("strong", "clip"), element("span", "clip"), buildEqualiser()];
  cover.ariaHidden = "true";
  sub.dir = "auto";
  const words = element("span", "track-words");
  words.append(name, sub);
  head.append(cover, words, bars);
  const [note, list] = [element("p", "hint"), element("ul", "place-channels")];
  const node = element("li", "place");
  node.append(head, note, list);
  const channels = new Map<string, Card<ChannelEntry>>();
  let guildId = "";
  head.addEventListener("click", () => choose(guildId, null));
  return {
    node,
    update(entry) {
      const { place, player, current, chosenId } = entry;
      guildId = place.guildId;
      if (current) head.setAttribute("aria-current", "true");
      else head.removeAttribute("aria-current");
      head.dataset.paused = String(player?.paused === true || player?.waiting === true);
      showCover(cover, coverUrl(player?.track) ?? place.iconUrl, initial(place.guildName));
      setText(name, place.guildName);
      setText(sub, placeSub(entry, t));
      bars.hidden = !player?.track;
      setText(note, noteOf(place, t));
      note.hidden = note.textContent === "";
      const entries = place.channels.map((channel) => ({ key: channel.id, place, channel, state: channelState(place, channel, chosenId) }));
      syncCards(list, channels, entries, () => buildChannel(t, choose));
    },
  };
}

export interface PlacesHandlers<T> {
  t: Translate;
  load: (signal: AbortSignal) => Promise<T>;
  // Null when the answer cannot be used, which receive() has then dealt with.
  receive: (result: T) => Place[] | null;
  now: () => { guildId: string | null; chosenId: string | null; players: ReadonlyMap<string, PlayerView> };
  choose: Choose;
}

export interface Places {
  render(): void;
}

// While it is open it has its own entry in the history, so Back closes it.
export function createPlaces<T>({ t, load, receive, now, choose }: PlacesHandlers<T>): Places {
  const dialog = byId<HTMLDialogElement>("places");
  const button = byId("place-btn");
  const list = byId("places-list");
  const cards = new Map<string, Card<PlaceEntry>>();
  let places: Place[] | null = null;
  let failed = false;
  let timer: number | undefined;
  const feed = createFeed(load, (result) => {
    const next = receive(result);
    const first = places === null;
    failed = !next;
    places = next ?? places;
    render();
    if (first && next) list.querySelector("[aria-current]")?.scrollIntoView({ block: "start" });
  });

  function statusKey(): string {
    if (places) return "PANEL_NO_GUILDS";
    return failed ? "PANEL_ERROR_OTHER" : "PANEL_VOICE_LOADING";
  }

  function render(): void {
    if (!dialog.open) return;
    const { guildId, chosenId, players } = now();
    const entries = (places ?? []).map((place) => {
      const current = place.guildId === guildId;
      return { key: place.guildId, place, player: players.get(place.guildId), current, chosenId: current ? chosenId : null };
    });
    syncCards(list, cards, entries, () => buildPlace(t, pick));
    byId("places-status").hidden = entries.length > 0;
    setText(byId("places-status"), t(statusKey()));
  }

  function pick(guildId: string, channelId: string | null): void {
    choose(guildId, channelId);
    dialog.close();
  }

  function open(): void {
    window.history.pushState({ places: true }, "");
    places = null;
    failed = false;
    dialog.showModal();
    button.ariaExpanded = "true";
    render();
    void feed.poll();
    timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void feed.poll();
    }, POLL_MS);
  }

  button.addEventListener("click", open);
  byId("places-close").addEventListener("click", () => dialog.close());
  window.addEventListener("popstate", () => dialog.close());
  dialog.addEventListener("close", () => {
    window.clearInterval(timer);
    feed.cancel();
    button.ariaExpanded = "false";
    const state: unknown = window.history.state;
    if (isRecord(state) && state.places === true) window.history.back();
  });
  return { render };
}
