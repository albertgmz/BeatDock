// The ways around the panel: the sidebar, and on small screens the server picker and the tabs.
import { byId, type Card, coverUrl, initial, setText, showCover, syncCards } from "./dom.js";
import { buildEqualiser, countTo, followMark, moveMark } from "./effects.js";
import { formatRoute, type Route, type ViewName } from "./route.js";
import { element, type GuildView, type PlayerView, safeUrl, titleText, type Translate } from "./shared.js";

export interface SidebarProps {
  // Its server is the chosen one.
  route: Route;
  guilds: GuildView[];
  players: ReadonlyMap<string, PlayerView>;
  listening: number | null;
}

interface RowEntry {
  key: string;
  guild: GuildView;
  player: PlayerView | undefined;
  current: boolean;
}

export interface Sidebar {
  render(props: SidebarProps): void;
}

function setCurrent(node: HTMLElement, current: boolean): void {
  if (current) node.setAttribute("aria-current", "page");
  else node.removeAttribute("aria-current");
}

function showGuildCover(node: HTMLElement, guild: GuildView, player: PlayerView | undefined): void {
  showCover(node, coverUrl(player?.track) ?? safeUrl(guild.iconUrl, true), initial(guild.name));
}

function trackText(player: PlayerView | undefined, t: Translate): string {
  if (!player?.track) return t("PANEL_GUILD_IDLE");
  const title = titleText(player.track.title, t);
  if (player.waiting) return `${t("PANEL_WAITING")}: ${title}`;
  return player.paused ? `${t("PANEL_PAUSED")}: ${title}` : title;
}

function buildRow(t: Translate): Card<RowEntry> {
  const link = element("a", "server");
  const [cover, name, sub, bars] = [element("span", "cover"), element("strong", "clip"), element("span", "clip"), buildEqualiser()];
  cover.ariaHidden = "true";
  sub.dir = "auto";
  const words = element("span", "track-words");
  words.append(name, sub);
  link.append(cover, words, bars);
  const node = element("li");
  node.append(link);
  return {
    node,
    update({ guild, player, current }) {
      link.href = formatRoute({ view: "room", guildId: guild.id });
      link.dataset.paused = String(player?.paused === true || player?.waiting === true);
      setCurrent(link, current);
      showGuildCover(cover, guild, player);
      setText(name, guild.name);
      setText(sub, trackText(player, t));
      bars.hidden = !player?.track;
    },
  };
}

function renderPicker({ guilds, players, route }: SidebarProps): void {
  const picker = byId<HTMLSelectElement>("server-picker");
  const guild = guilds.find((item) => item.id === route.guildId);
  setText(byId("picker-name"), guild?.name ?? "");
  if (guild) showGuildCover(byId("picker-cover"), guild, players.get(guild.id));
  // A list that is open closes when its options change.
  const look = JSON.stringify(guilds.map(({ id, name }) => [id, name]));
  if (picker.dataset.look !== look) {
    picker.dataset.look = look;
    picker.replaceChildren(...guilds.map(({ id, name }) => new Option(name, id)));
  }
  if (guild && picker.value !== guild.id) picker.value = guild.id;
}

export function createSidebar(t: Translate, onPick: (guildId: string) => void): Sidebar {
  const list = byId("server-list");
  const marked = [byId("main-nav"), byId("server-scroll"), byId("tabs")];
  const links = [...document.querySelectorAll<HTMLAnchorElement>("a[data-view]")];
  const rows = new Map<string, Card<RowEntry>>();
  marked.forEach(followMark);
  byId<HTMLSelectElement>("server-picker").addEventListener("change", (event) => {
    if (event.currentTarget instanceof HTMLSelectElement) onPick(event.currentTarget.value);
  });
  return {
    render(props) {
      const { route, guilds, players, listening } = props;
      for (const link of links) {
        const view = link.dataset.view as ViewName;
        link.href = formatRoute({ view, guildId: route.guildId });
        setCurrent(link, view === route.view);
      }
      const inRoom = route.view === "room" || route.view === "queue";
      const entries = guilds.map((guild) => ({ key: guild.id, guild, player: players.get(guild.id), current: inRoom && guild.id === route.guildId }));
      syncCards(list, rows, entries, () => buildRow(t));
      countTo(byId("live-count"), listening, String);
      renderPicker(props);
      marked.forEach(moveMark);
    },
  };
}
