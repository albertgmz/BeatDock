// "Listen here": a YouTube player that follows the chosen server. It is built on the click and removed on close,
// so nothing is asked of YouTube before. It is driven by messages, because the page loads no script but its own.
import { byId, setText, trackLink } from "./dom.js";
import { element, type GuildView, isRecord, type PlayerView, progressOf, safeUrl, type Translate } from "./shared.js";

const PLAYER_ORIGIN = "https://www.youtube-nocookie.com";
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const WATCH_HOSTS = new Set(["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com"]);
const MAX_DRIFT_S = 3;
const CORRECTION_MS = 10_000;
const HELLO_MS = 250;
const MAX_HELLOS = 40;
const AUTOPLAY_GAP_MS = 5000;
const [ENDED, PLAYING, BUFFERING] = [0, 1, 3];

export interface Target {
  videoId: string;
  // In seconds, or null when there is no point to go to: a live stream.
  position: number | null;
  paused: boolean;
}

export interface Following {
  videoId: string;
  // What the player last said, or null until it speaks.
  state: number | null;
  time: number | null;
  // The pause of the server that was already passed on.
  paused: boolean;
  correctedAt: number;
}

export type Step = "none" | "load" | "pause" | "play" | "seek";

export type PlayerMessage = { kind: "error" } | { kind: "info"; state: number | null; time: number | null; videoId: string | null };

function idInPath({ hostname, pathname }: URL): string | null {
  if (hostname === "youtu.be") return pathname.slice(1);
  return /^\/(?:shorts|embed|live)\/([^/]+)$/.exec(pathname)?.[1] ?? null;
}

export function videoIdOf(uri: string | null | undefined): string | null {
  const href = safeUrl(uri, true);
  if (href === null) return null;
  const url = new URL(href);
  const onWatch = WATCH_HOSTS.has(url.hostname);
  if (!onWatch && url.hostname !== "youtu.be") return null;
  const id = onWatch && url.pathname === "/watch" ? url.searchParams.get("v") : idInPath(url);
  return id !== null && VIDEO_ID.test(id) ? id : null;
}

export function embedUrl(videoId: string, origin: string, position: number | null): string {
  const url = new URL(`/embed/${videoId}`, PLAYER_ORIGIN);
  url.search = new URLSearchParams({
    autoplay: "1",
    playsinline: "1",
    enablejsapi: "1",
    origin,
    ...(position === null ? {} : { start: String(Math.floor(position)) }),
  }).toString();
  return url.href;
}

// YouTube refuses many music videos on a page opened by its IP address.
export function isAddress(hostname: string): boolean {
  return /^(?:\d+\.){3}\d+$|^\[/.test(hostname);
}

function parseJson(data: unknown): unknown {
  if (typeof data !== "string") return null;
  try {
    return JSON.parse(data);
  } catch {
    return null;
  }
}

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function readMessage(data: unknown): PlayerMessage | null {
  const message = parseJson(data);
  if (!isRecord(message)) return null;
  if (message.event === "onError") return { kind: "error" };
  const { event, info } = message;
  if ((event !== "infoDelivery" && event !== "initialDelivery") || !isRecord(info)) return null;
  const video = isRecord(info.videoData) ? info.videoData.video_id : null;
  return { kind: "info", state: finite(info.playerState), time: finite(info.currentTime), videoId: typeof video === "string" ? video : null };
}

// A positive drift means that the server is ahead.
function needsSeek(drift: number, state: number | null): boolean {
  if (state === PLAYING) return Math.abs(drift) > MAX_DRIFT_S;
  // The same video from the start again, such as with the loop on.
  return state === ENDED && drift < -MAX_DRIFT_S;
}

function canPause(state: number | null): boolean {
  return state === PLAYING || state === BUFFERING;
}

// A pause and a resume are passed on once each, so whoever pauses or plays in the player itself is left alone.
export function decide(target: Target, following: Following, now: number): Step {
  if (target.videoId !== following.videoId) return "load";
  const { state, time, paused, correctedAt } = following;
  if (target.paused) return !paused && canPause(state) ? "pause" : "none";
  if (paused) return "play";
  if (target.position === null || time === null) return "none";
  return needsSeek(target.position - time, state) && now - correctedAt >= CORRECTION_MS ? "seek" : "none";
}

function buildFrame(src: string): HTMLIFrameElement {
  const frame = element("iframe");
  frame.allow = "autoplay; encrypted-media; picture-in-picture";
  // The page sends no referrer, and YouTube does not play without one.
  frame.referrerPolicy = "strict-origin-when-cross-origin";
  frame.src = src;
  return frame;
}

// The iframe and the messages to and from it.
function createFrame(holder: HTMLElement, receive: (message: PlayerMessage) => void) {
  let frame: HTMLIFrameElement | null = null;
  let hello: number | undefined;
  let answered = false;

  const post = (message: Record<string, unknown>) => frame?.contentWindow?.postMessage(JSON.stringify(message), PLAYER_ORIGIN);
  const command = (func: string, ...args: unknown[]) => post({ event: "command", func, args });

  // The player answers only once its own script runs, which is some time after the iframe has loaded.
  function greet(): void {
    let left = MAX_HELLOS;
    window.clearInterval(hello);
    hello = window.setInterval(() => {
      if (answered || left-- === 0) window.clearInterval(hello);
      else {
        post({ event: "listening" });
        command("addEventListener", "onError");
      }
    }, HELLO_MS);
  }

  function close(): void {
    window.clearInterval(hello);
    frame?.remove();
    frame = null;
    answered = false;
  }

  window.addEventListener("message", (event) => {
    if (!frame || event.source !== frame.contentWindow || event.origin !== PLAYER_ORIGIN) return;
    const message = readMessage(event.data);
    if (!message) return;
    answered = true;
    receive(message);
  });
  return {
    command,
    close,
    answered: () => answered,
    open(src: string) {
      close();
      frame = buildFrame(src);
      frame.addEventListener("load", greet);
      holder.replaceChildren(frame);
    },
  };
}

type Connect = (receive: (message: PlayerMessage) => void) => Pick<ReturnType<typeof createFrame>, "command" | "close" | "answered" | "open">;

// Keeps the player on the server's video, at its point.
export function createFollower(connect: Connect, origin: string, onError: (videoId: string) => void) {
  let aim: (() => Target) | null = null;
  let following: Following | null = null;
  const frame = connect(receive);

  function load({ videoId, position }: Target): void {
    following = { videoId, state: null, time: null, paused: false, correctedAt: -Infinity };
    if (frame.answered()) frame.command("loadVideoById", videoId, ...(position === null ? [] : [position]));
    else frame.open(embedUrl(videoId, origin, position));
  }

  function sync(): void {
    if (!aim) return;
    const target = aim();
    if (!following) {
      load(target);
      return;
    }
    const step = decide(target, following, Date.now());
    if (step === "load") load(target);
    if (step === "pause" || step === "play") {
      following.paused = target.paused;
      frame.command(`${step}Video`);
    }
    if (step === "seek") {
      following.correctedAt = Date.now();
      frame.command("seekTo", target.position, true);
    }
  }

  function receive(message: PlayerMessage): void {
    if (!following) return;
    if (message.kind === "error") {
      onError(following.videoId);
      return;
    }
    // The last words of the video before this one.
    if (message.videoId !== null && message.videoId !== following.videoId) return;
    following.state = message.state ?? following.state;
    following.time = message.time ?? following.time;
    sync();
  }

  return {
    follow(next: () => Target) {
      aim = next;
      sync();
    },
    close() {
      aim = null;
      following = null;
      frame.close();
    },
  };
}

function buildFailure(videoId: string, t: Translate): Node[] {
  const link = trackLink(`https://www.youtube.com/watch?v=${videoId}`, t("PANEL_LISTEN_OPEN"));
  link.className = "btn";
  const hint = isAddress(window.location.hostname) ? [element("p", "hint", t("PANEL_LISTEN_ADDRESS"))] : [];
  return [element("p", undefined, t("PANEL_LISTEN_ERROR")), ...hint, link];
}

export interface ListenProps {
  guild: GuildView | undefined;
  player: PlayerView | undefined;
  fetchedAt: number;
}

export interface Listen {
  render(props: ListenProps): void;
  isOpen(): boolean;
}

function renderButton(button: HTMLElement, { player }: ListenProps, open: boolean, t: Translate): void {
  const refused = !!player?.track && videoIdOf(player.track.uri) === null;
  button.ariaPressed = String(open);
  button.ariaDisabled = refused ? "true" : null;
  button.title = refused ? t("PANEL_LISTEN_ONLY_YOUTUBE") : "";
}

export function targetOf({ player, fetchedAt }: ListenProps, videoId: string): Target {
  // While the server's track is held, the video plays on its own.
  const at = player && !player.waiting && progressOf(player, Date.now() - fetchedAt);
  return { videoId, position: at ? at.position / 1000 : null, paused: player?.paused === true };
}

// The block around the player: the video, or why it does not play.
function createStage(t: Translate) {
  const [block, holder, failure] = [byId("listen"), byId("listen-video"), byId("listen-failure")];
  let shown = "";
  return {
    block,
    holder,
    showFailure: (videoId: string | null): void => {
      failure.hidden = videoId === null;
      holder.hidden = videoId !== null;
      const look = `${document.documentElement.lang} ${videoId}`;
      if (videoId === null || look === shown) return;
      shown = look;
      failure.replaceChildren(...buildFailure(videoId, t));
    },
    // Dialogs on a small screen end where the player starts.
    place: (): void => {
      const frame = holder.querySelector("iframe");
      if (frame) frame.title = t("PANEL_LISTEN_TITLE");
      const taken = block.hidden ? 0 : window.innerHeight - block.getBoundingClientRect().top;
      document.documentElement.style.setProperty("--listen-foot", `${taken}px`);
    },
  };
}

// What a new answer means for a player that is open for a server.
export function verdict(guildId: string, { guild, player }: ListenProps, playedAt: number): "wait" | "close" | "refuse" | "follow" {
  if (!player || guild?.id !== guildId) return "close";
  if (player.track) return videoIdOf(player.track.uri) === null ? "refuse" : "follow";
  // Between two songs of the autoplay the server has none for a moment.
  return player.autoplay && Date.now() - playedAt < AUTOPLAY_GAP_MS ? "wait" : "close";
}

// The player of one server at a time, and what to do when its video does not play.
function createSession(t: Translate, refuse: () => void) {
  const [stage, button, closeButton] = [createStage(t), byId<HTMLButtonElement>("listen-btn"), byId("listen-close")];
  const follower = createFollower((receive) => createFrame(stage.holder, receive), window.location.origin, fail);
  let guildId: string | null = null;
  let failedId: string | null = null;
  let playedAt = 0;

  function fail(videoId: string): void {
    const hadFocus = stage.holder.contains(document.activeElement);
    failedId = videoId;
    follower.close();
    stage.showFailure(videoId);
    if (hadFocus) closeButton.focus({ preventScroll: true });
  }

  function follow(props: ListenProps): void {
    const videoId = videoIdOf(props.player?.track?.uri);
    if (videoId === null) return;
    playedAt = Date.now();
    if (videoId !== failedId) failedId = null;
    stage.showFailure(failedId);
    if (failedId === null) follower.follow(() => targetOf(props, videoId));
  }

  function close(): void {
    const hadFocus = stage.block.contains(document.activeElement);
    guildId = null;
    failedId = null;
    follower.close();
    stage.block.hidden = true;
    const next = button.checkVisibility() && !button.disabled ? button : byId("main-content");
    if (hadFocus) next.focus({ preventScroll: true });
  }

  return {
    close,
    isOpen: () => guildId !== null,
    open(props: ListenProps) {
      guildId = props.guild?.id ?? null;
      // The player may only start where it can be seen.
      stage.block.hidden = false;
      follow(props);
      closeButton.focus({ preventScroll: true });
    },
    update(props: ListenProps) {
      const next = guildId === null ? "wait" : verdict(guildId, props, playedAt);
      if (next === "follow") follow(props);
      if (next === "close" || next === "refuse") close();
      if (next === "refuse") refuse();
    },
    place: stage.place,
  };
}

export function createListen(t: Translate, refuse: () => void): Listen {
  const button = byId("listen-btn");
  const session = createSession(t, refuse);
  let props: ListenProps = { guild: undefined, player: undefined, fetchedAt: 0 };

  function show(): void {
    renderButton(button, props, session.isOpen(), t);
    setText(byId("listen-note"), t(props.player?.waiting ? "PANEL_LISTEN_ALONE" : "PANEL_LISTEN_NOTE"));
    session.place();
  }

  function close(): void {
    session.close();
    show();
  }

  button.addEventListener("click", () => {
    if (button.ariaDisabled === "true") refuse();
    else if (session.isOpen()) close();
    else {
      session.open(props);
      show();
    }
  });
  byId("listen-close").addEventListener("click", close);
  window.addEventListener("resize", () => session.place());
  return {
    isOpen: session.isOpen,
    render(next) {
      props = next;
      session.update(next);
      show();
    },
  };
}
