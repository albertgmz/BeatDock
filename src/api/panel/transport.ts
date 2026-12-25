// The bar that controls the chosen server. On small screens it is the mini player, or the controls of the Room view.
import { byId, coverUrl, setLabel, setText, showCover } from "./dom.js";
import { formatRoute } from "./route.js";
import { clampVolume, formatDuration, type GuildView, type LoopMode, type PlayerView, progressOf, titleText, type Translate } from "./shared.js";

const VOLUME_DEBOUNCE_MS = 400;
const NEXT_LOOP: Record<LoopMode, LoopMode> = { off: "track", track: "queue", queue: "off" };
const LOOP_LABEL_KEYS: Record<LoopMode, string> = {
  off: "PANEL_LOOP_OFF",
  track: "PANEL_LOOP_TRACK",
  queue: "PANEL_LOOP_QUEUE",
};

export interface TransportProps {
  guild: GuildView | undefined;
  player: PlayerView | undefined;
  fetchedAt: number;
  place: string;
}

export interface Transport {
  render(props: TransportProps): void;
  tick(now: number): void;
  reset(): void;
}

export type Act = (guildId: string, action: string, body?: Record<string, unknown>) => Promise<unknown>;

// The level under the finger wins over the one the bot last answered, until the bot has it.
function createVolume(t: Translate, act: Act) {
  const input = byId<HTMLInputElement>("volume-input");
  const drafts = new Map<string, number>();
  const timers = new Map<string, number>();
  let guildId: string | null = null;

  function show(level: number): void {
    const text = t("PANEL_VOLUME_VALUE", level);
    input.value = String(level);
    input.style.setProperty("--v", `${level}%`);
    input.ariaValueText = text;
    byId("volume").title = `${t("PANEL_VOLUME_LABEL")}: ${text}`;
  }

  async function send(id: string, level: number): Promise<void> {
    timers.delete(id);
    await act(id, "volume", { level });
    if (!timers.has(id)) drafts.delete(id);
  }

  input.addEventListener("input", () => {
    if (guildId === null) return;
    const [id, level] = [guildId, clampVolume(Number(input.value))];
    show(level);
    drafts.set(id, level);
    window.clearTimeout(timers.get(id));
    timers.set(id, window.setTimeout(() => void send(id, level), VOLUME_DEBOUNCE_MS));
  });
  return {
    render(id: string | null, volume: number | undefined) {
      guildId = id;
      input.disabled = volume === undefined;
      show(drafts.get(id ?? "") ?? volume ?? 0);
    },
    reset() {
      for (const timer of timers.values()) window.clearTimeout(timer);
      timers.clear();
      drafts.clear();
    },
  };
}

function createStopDialog(t: Translate, act: Act) {
  const dialog = byId<HTMLDialogElement>("stop-dialog");
  let guild: GuildView | undefined;
  byId("stop-cancel").addEventListener("click", () => dialog.close());
  byId("stop-confirm").addEventListener("click", () => {
    dialog.close();
    if (guild) void act(guild.id, "stop");
  });
  return {
    open(target: GuildView) {
      guild = target;
      setText(byId("stop-question"), t("PANEL_STOP_CONFIRM", target.name));
      dialog.showModal();
    },
    // The question goes away with the music it is about.
    closeUnless(target: GuildView | undefined) {
      if (dialog.open && guild?.id !== target?.id) dialog.close();
    },
  };
}

function renderLabels(player: PlayerView | undefined, t: Translate): void {
  const loop = player?.loop ?? "off";
  setLabel(byId("shuffle-btn"), t("PANEL_BUTTON_SHUFFLE"));
  setLabel(byId("back-btn"), t("PANEL_BUTTON_BACK"));
  setLabel(byId("pause-btn"), t(player?.paused === false ? "PANEL_BUTTON_PAUSE" : "PANEL_BUTTON_RESUME"));
  setLabel(byId("skip-btn"), t("PANEL_BUTTON_SKIP"));
  setLabel(byId("loop-btn"), t("PANEL_LOOP_LABEL", t(LOOP_LABEL_KEYS[loop])));
  setLabel(byId("autoplay-btn"), t(player?.autoplay ? "PANEL_BUTTON_AUTOPLAY_ON" : "PANEL_BUTTON_AUTOPLAY_OFF"));
  setLabel(byId("stop-btn"), t("PANEL_BUTTON_STOP"));
  byId("loop-btn").dataset.loop = loop;
  byId("autoplay-btn").ariaPressed = String(player?.autoplay === true);
}

function renderTrack({ guild, player, place }: TransportProps, t: Translate): void {
  const track = player?.track;
  showCover(byId("bar-cover"), coverUrl(track));
  setText(byId("bar-title"), track ? titleText(track.title, t) : t("PANEL_NOTHING_LOADED"));
  setText(byId("bar-place"), place);
  byId<HTMLAnchorElement>("bar-track").href = formatRoute({ view: "room", guildId: guild?.id ?? null });
}

export function createTransport(t: Translate, act: Act): Transport {
  const bar = byId("transport");
  const buttons = [...bar.querySelectorAll<HTMLButtonElement>("button")];
  const progress = byId<HTMLProgressElement>("progress");
  const volume = createVolume(t, act);
  const stop = createStopDialog(t, act);
  let props: TransportProps = { guild: undefined, player: undefined, fetchedAt: 0, place: "" };

  function on(id: string, action: string, body?: (player: PlayerView) => Record<string, unknown>): void {
    byId(id).addEventListener("click", () => {
      const { guild, player } = props;
      if (guild && player) void act(guild.id, action, body?.(player));
    });
  }
  on("shuffle-btn", "shuffle");
  on("back-btn", "back");
  on("skip-btn", "skip");
  on("loop-btn", "loop", (player) => ({ mode: NEXT_LOOP[player.loop] }));
  on("autoplay-btn", "autoplay", (player) => ({ enabled: !player.autoplay }));
  byId("pause-btn").addEventListener("click", () => {
    const { guild, player } = props;
    if (guild && player) void act(guild.id, player.paused ? "resume" : "pause");
  });
  byId("stop-btn").addEventListener("click", () => {
    if (props.guild) stop.open(props.guild);
  });

  function tick(now: number): void {
    const { player, fetchedAt } = props;
    const at = (player && progressOf(player, now - fetchedAt)) ?? { position: 0, duration: 0 };
    const live = player?.track?.isStream === true;
    byId("bar-live").hidden = !live;
    byId("bar-time").hidden = live;
    progress.max = at.duration || 1;
    progress.value = at.position;
    const [position, length] = [formatDuration(at.position), formatDuration(at.duration)];
    setText(byId("bar-position"), position);
    setText(byId("bar-length"), length);
    progress.ariaValueText = `${position} / ${length}`;
  }

  return {
    render(next) {
      props = next;
      const { guild, player } = next;
      const focused = buttons.find((button) => button === document.activeElement);
      for (const button of buttons) button.disabled = !player?.track;
      bar.dataset.paused = String(player?.paused !== false);
      stop.closeUnless(player ? guild : undefined);
      renderTrack(next, t);
      renderLabels(player, t);
      volume.render(guild?.id ?? null, player?.volume);
      tick(Date.now());
      // A button that turns off loses the focus.
      if (focused?.disabled) byId("query-input").focus({ preventScroll: true });
    },
    tick,
    reset: () => volume.reset(),
  };
}
