// Home: the mascot and what it says, the numbers, and the latest of what was played.
import type { HistoryEntry } from "./data.js";
import { byId, type Format, setText, swapChildren } from "./dom.js";
import { countTo } from "./effects.js";
import { buildHistoryRow } from "./history.js";
import { countListening, type Room } from "./live.js";
import { mountMascot } from "./mascot.js";
import type { Mood } from "./pose.js";
import { type GuildView, titleText, type Translate } from "./shared.js";
import { showNumbers, showTopTracks, type StatsEntry } from "./stats.js";

const LATEST = 5;
const TALK_MS_PER_LETTER = 45;
const MAX_TALK_MS = 3200;

const isPlaying = ({ player }: Room): boolean => player.playing && !player.paused && !player.waiting;

// Keeps the direction of a title or a name from turning the sentence around it.
const isolate = (text: string): string => `\u2068${text}\u2069`;

// rooms is null until the first answer.
export function moodOf(rooms: readonly Room[] | null): Mood {
  if (rooms?.length === 0) return "sleep";
  return rooms?.some(isPlaying) ? "music" : "awake";
}

export function lineOf(rooms: readonly Room[] | null, t: Translate): string {
  if (rooms === null) return t("PANEL_LOADING");
  const playing = rooms.filter(isPlaying);
  const [first] = playing;
  if (first && playing.length > 1) return t("PANEL_HOME_PLAYING_MANY", playing.length);
  if (first) return t("PANEL_HOME_PLAYING", isolate(titleText(first.player.track.title, t)), isolate(first.guildName));
  const waiting = rooms.find((room) => room.player.waiting);
  if (waiting) return t("PANEL_WAITING_IN", isolate(waiting.channelName ?? waiting.guildName));
  const paused = rooms[0];
  return paused ? t("PANEL_HOME_PAUSED", isolate(paused.guildName)) : t("PANEL_HOME_QUIET");
}

export interface HomeProps {
  rooms: Room[] | null;
  guilds: GuildView[];
  guild: GuildView | undefined;
  history: HistoryEntry[] | null;
  entry: StatsEntry | undefined;
  now: number;
}

export interface Home {
  render(props: HomeProps): void;
}

export function createHome(format: Format): Home {
  const { t, formatNumber } = format;
  const line = byId("home-line");
  const mascot = mountMascot(byId("home-mascot"));

  function say(text: string): void {
    if (line.textContent === text) return;
    line.textContent = text;
    mascot.talk(Math.min(MAX_TALK_MS, text.length * TALK_MS_PER_LETTER));
  }

  function showLatest(guild: GuildView | undefined, latest: HistoryEntry[]): void {
    setText(byId("home-history-title"), guild ? t("PANEL_HISTORY_FOR", guild.name) : "");
    swapChildren(byId("home-history"), latest.map((item, index) => buildHistoryRow(item, `latest:${index}`, format)));
    byId("home-history-block").hidden = latest.length === 0;
  }

  return {
    render({ rooms, guilds, guild, history, entry, now }) {
      const stats = entry?.stats ?? null;
      const tracks = stats?.tracks ?? [];
      mascot.setMood(moodOf(rooms));
      say(lineOf(rooms, t));
      byId("home-find").hidden = rooms?.length !== 0;
      showNumbers("home", stats, now, format);
      countTo(byId("home-listening"), countListening(rooms), formatNumber);
      countTo(byId("home-servers"), rooms && guilds.length, formatNumber);
      showTopTracks(byId("home-tracks"), tracks, format);
      byId("home-tracks-block").hidden = tracks.length === 0;
      showLatest(guild, history?.slice(0, LATEST) ?? []);
    },
  };
}
