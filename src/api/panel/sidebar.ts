// The ways around the panel: the sidebar, the button with the chosen server, and on small screens the tabs.
import { byId, type Card, coverUrl, initial, setText, showCover, syncCards } from "./dom.js";
import { buildEqualiser, followMark, moveMark } from "./effects.js";
import { formatRoute, type Route, viewForServer, type ViewName } from "./route.js";
import { element, type GuildView, type PlayerView, safeUrl, titleText, type Translate } from "./shared.js";

export interface SidebarProps {
  // Its server is the chosen one.
  route: Route;
  guilds: GuildView[];
  players: ReadonlyMap<string, PlayerView>;
  // Its channel, in words.
  place: string;
}

interface RowEntry {
  key: string;
  guild: GuildView;
  player: PlayerView | undefined;
  view: ViewName;
  current: boolean;
}

export interface Sidebar {
  render(props: SidebarProps): void;
}

function setCurrent(node: HTMLElement, current: boolean, kind = "page"): void {
  if (current) node.setAttribute("aria-current", kind);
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
    update({ guild, player, view, current }) {
      link.href = formatRoute({ view, guildId: guild.id });
      link.dataset.paused = String(player?.paused === true || player?.waiting === true);
      setCurrent(link, current, "true");
      showGuildCover(cover, guild, player);
      setText(name, guild.name);
      setText(sub, trackText(player, t));
      bars.hidden = !player?.track;
    },
  };
}

function renderPlace({ guilds, players, route, place }: SidebarProps): void {
  const guild = guilds.find((item) => item.id === route.guildId);
  byId("place-btn").hidden = !guild;
  if (!guild) return;
  setText(byId("place-name"), guild.name);
  setText(byId("place-channel"), place);
  showGuildCover(byId("place-cover"), guild, players.get(guild.id));
}

export function createSidebar(t: Translate): Sidebar {
  const list = byId("server-list");
  const marked = [byId("main-nav"), byId("server-scroll"), byId("tabs")];
  const links = [...document.querySelectorAll<HTMLAnchorElement>("a[data-view]")];
  const rows = new Map<string, Card<RowEntry>>();
  marked.forEach(followMark);
  return {
    render(props) {
      const { route, guilds, players } = props;
      for (const link of links) {
        const view = link.dataset.view as ViewName;
        link.href = formatRoute({ view, guildId: route.guildId });
        setCurrent(link, view === (route.view === "totals" ? "stats" : route.view));
      }
      const view = viewForServer(route.view);
      const entries = guilds.map((guild) => ({ key: guild.id, guild, player: players.get(guild.id), view, current: guild.id === route.guildId }));
      syncCards(list, rows, entries, () => buildRow(t));
      renderPlace(props);
      marked.forEach(moveMark);
    },
  };
}
