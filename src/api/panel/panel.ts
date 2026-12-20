// The web panel in the browser: it signs in with the API token, then reads the bot and drives it through /api/v1.
// webPanel.ts serves it transpiled as /panel.js, with the DEFAULT_LANGUAGE strings in the page's #panel-strings block.
// Text from Discord and from tracks only ever goes in as text, never as HTML. Type-checked with this folder's tsconfig.json.

type Loop = "off" | "track" | "queue";

interface Guild {
  id: string;
  name: string;
  iconUrl: string | null;
  playing: boolean;
  voiceChannelId: string | null;
}

interface Track {
  title: string;
  author: string | null;
  uri: string | null;
  artworkUrl: string | null;
  source: string | null;
  durationMs: number;
  isStream: boolean;
}

interface Player {
  voiceChannelId: string | null;
  playing: boolean;
  paused: boolean;
  volume: number;
  loop: Loop;
  autoplay: boolean;
  positionMs: number;
  track: Track | null;
  queueLength: number;
}

interface VoiceChannel {
  id: string;
  name: string;
  listeners: number;
  full: boolean;
  joinable: boolean;
}

interface Status {
  uptimeMs: number;
  pingMs: number;
  lavalink: { connected: boolean };
}

// A guild where the bot has a player.
interface Live {
  guild: Guild;
  player: Player;
  queue: Track[];
  channels: VoiceChannel[];
}

interface Snapshot {
  guilds: Guild[];
  live: Live[];
  status: Status;
  // The voice channels of the guild the play form had picked.
  channelsGuild: string | undefined;
  channels: VoiceChannel[];
  at: number;
}

interface Option {
  value: string;
  label: string;
  disabled: boolean;
}

type Child = Node | string | null | undefined;

const POLL_MS = 5000;
// A read that hangs (the bot's host unreachable, say) gives up, so the page can say the bot is not answering.
// Orders have no such limit: one cut off may still have been carried out, and repeating it would do it twice.
const READ_TIMEOUT_MS = 10_000;
// Arrow keys move the volume one step at a time: the level goes once they stop.
const VOLUME_DELAY_MS = 300;
const NEXT_SHOWN = 5;
const TOKEN_KEY = "beatdock-api-token";
const LOOP_NEXT: Record<Loop, Loop> = { off: "track", track: "queue", queue: "off" };
const LOOP_LABELS: Record<Loop, string> = { off: "PANEL_LOOP_OFF", track: "PANEL_LOOP_TRACK", queue: "PANEL_LOOP_QUEUE" };
const SOURCES: Record<string, string> = {
  youtube: "YouTube",
  youtubemusic: "YouTube Music",
  spotify: "Spotify",
  soundcloud: "SoundCloud",
  bandcamp: "Bandcamp",
  twitch: "Twitch",
  vimeo: "Vimeo",
  deezer: "Deezer",
  applemusic: "Apple Music",
};

class ApiFailure extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly retryAfter = 0,
  ) {
    super(message);
  }
}

const strings = readStrings();
const locale = document.documentElement.lang || "en";
const relative = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
// "80%", "80 %" or "%80", as the language writes it.
const percent = (level: number | string): string => new Intl.NumberFormat(locale, { style: "percent" }).format(Number(level) / 100);

let token = "";
let snapshot: Snapshot | undefined;
let failing = false;
let submitting = false;
let drawn = "";
let timer: ReturnType<typeof setTimeout> | undefined;
// Bumped by every refresh and sign-out: an answer from an older round is dropped.
let generation = 0;

function readStrings(): Record<string, string> {
  const parsed: unknown = JSON.parse(document.getElementById("panel-strings")?.textContent ?? "{}");
  return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, string>) : {};
}

function t(key: string, ...args: (string | number)[]): string {
  return args.reduce<string>((text, arg, index) => text.replaceAll(`{${index}}`, String(arg)), strings[key] ?? key);
}

function byId<T extends HTMLElement = HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`#${id} is missing`);
  return node as T;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, attributes: Record<string, string> = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  for (const child of children) if (child !== null && child !== undefined) node.append(child);
  return node;
}

// Links may be http(s); images only https, which is all the page's content policy loads.
const webUrl = (url: string | null): string | null => (url !== null && /^https?:\/\//i.test(url) ? url : null);
const httpsUrl = (url: string | null): string | null => (url !== null && /^https:\/\//i.test(url) ? url : null);
// The bot's own messages carry Discord's bold markers.
const plain = (text: string): string => text.replaceAll("**", "");

function clock(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  const rest = String(seconds % 60).padStart(2, "0");
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, "0")}:${rest}` : `${minutes}:${rest}`;
}

// The largest whole unit, in the page's language: "3 hours", "3 horas", "3 saat".
function duration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  const [value, unit] =
    seconds >= 172_800 ? [Math.floor(seconds / 86_400), "day"]
    : seconds >= 3600 ? [Math.floor(seconds / 3600), "hour"]
    : seconds >= 60 ? [Math.floor(seconds / 60), "minute"]
    : [seconds, "second"];
  return new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay: "long" }).format(value);
}

// sessionStorage unless the person asks to be remembered. Storage can be off (some private windows): the token then lasts
// until the page closes.
function readStored(remember: boolean): string | null {
  try {
    return (remember ? localStorage : sessionStorage).getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

function store(value: string | null, remember: boolean): void {
  try {
    const area = remember ? localStorage : sessionStorage;
    if (value === null) area.removeItem(TOKEN_KEY);
    else area.setItem(TOKEN_KEY, value);
  } catch {
    // No storage: nothing to keep or forget.
  }
}

function forgetToken(): void {
  store(null, false);
  store(null, true);
}

interface ErrorBody {
  error?: { code?: unknown; message?: unknown };
}

function failure(response: Response, body: unknown): ApiFailure {
  const error = (body as ErrorBody | null)?.error;
  const code = typeof error?.code === "string" ? error.code : String(response.status);
  const message = typeof error?.message === "string" ? error.message : "";
  return new ApiFailure(response.status, code, message, Number(response.headers.get("retry-after") ?? 0));
}

async function call(path: string, init: RequestInit): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(`api/v1${path}`, { ...init, cache: "no-store" });
  } catch {
    throw new ApiFailure(0, "UNREACHABLE", "");
  }
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) throw failure(response, body);
  return body;
}

function get<T>(path: string): Promise<T> {
  return call(path, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(READ_TIMEOUT_MS) }) as Promise<T>;
}

function post(path: string, body: object = {}): Promise<{ message?: string }> {
  const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
  return call(path, { method: "POST", headers, body: JSON.stringify(body) }) as Promise<{ message?: string }>;
}

const guildPath = (guildId: string, rest: string): string => `/guilds/${encodeURIComponent(guildId)}/${rest}`;

// The panel's own words where it has them, else the bot's message, which is already in DEFAULT_LANGUAGE.
function explain(error: unknown): string {
  if (!(error instanceof ApiFailure)) return t("PANEL_ERROR", error instanceof Error ? error.message : "?");
  return strings[`PANEL_ERROR_${error.code}`] ?? (error.message ? plain(error.message) : t("PANEL_ERROR", error.code));
}

// A refused token, or this address locked out: polling stops, so a stale token cannot keep failing.
function signedOut(error: unknown): boolean {
  if (!(error instanceof ApiFailure) || (error.status !== 401 && error.status !== 429)) return false;
  if (error.status === 401) forgetToken();
  showSignIn(error.status === 401 ? t("PANEL_TOKEN_REJECTED") : t("PANEL_LOCKED_OUT", error.retryAfter));
  return true;
}

function showSignIn(message: string): void {
  clearTimeout(timer);
  generation++;
  token = "";
  snapshot = undefined;
  drawn = "";
  byId("app").hidden = true;
  byId("signin").hidden = false;
  byId("signin-msg").textContent = message;
  byId("token").focus();
}

function showApp(): void {
  byId("signin").hidden = true;
  byId("app").hidden = false;
}

// One request checks the token, so a mistyped one costs a single failed attempt.
async function signIn(event: SubmitEvent): Promise<void> {
  event.preventDefault();
  const input = byId<HTMLInputElement>("token");
  const button = byId<HTMLButtonElement>("signin-go");
  button.disabled = true;
  token = input.value.trim();
  try {
    await get("/guilds");
    const remember = byId<HTMLInputElement>("remember").checked;
    store(token, remember);
    store(null, !remember);
    input.value = "";
    showApp();
    await refresh();
  } catch (error) {
    if (!signedOut(error)) showSignIn(explain(error));
  } finally {
    button.disabled = false;
  }
}

async function channelsOf(guildId: string): Promise<VoiceChannel[]> {
  return (await get<{ channels: VoiceChannel[] }>(guildPath(guildId, "channels"))).channels;
}

async function loadLive(guild: Guild): Promise<Live | null> {
  const [{ player }, { tracks }, channels] = await Promise.all([
    get<{ player: Player | null }>(guildPath(guild.id, "player")),
    get<{ tracks: Track[] }>(guildPath(guild.id, "queue")),
    channelsOf(guild.id),
  ]);
  return player ? { guild, player, queue: tracks, channels } : null;
}

// The play form's guild: the one picked, else one where the bot plays, else the first.
function pickedGuild(guilds: Guild[]): string | undefined {
  const value = byId<HTMLSelectElement>("play-guild").value;
  return (guilds.find((guild) => guild.id === value) ?? guilds.find((guild) => guild.voiceChannelId !== null) ?? guilds[0])?.id;
}

async function load(): Promise<Snapshot> {
  const [{ guilds }, status] = await Promise.all([get<{ guilds: Guild[] }>("/guilds"), get<Status>("/status")]);
  const inVoice = guilds.filter((guild) => guild.voiceChannelId !== null);
  const live = (await Promise.all(inVoice.map(loadLive))).filter((entry) => entry !== null);
  const channelsGuild = pickedGuild(guilds);
  const known = live.find((entry) => entry.guild.id === channelsGuild)?.channels;
  const channels = known ?? (channelsGuild === undefined ? [] : await channelsOf(channelsGuild));
  return { guilds, live, status, channelsGuild, channels, at: Date.now() };
}

function schedule(): void {
  clearTimeout(timer);
  if (token && document.visibilityState === "visible") timer = setTimeout(() => void refresh(), POLL_MS);
}

async function refresh(): Promise<void> {
  clearTimeout(timer);
  // An order that ends after a sign-out asks for one; without a token it would only add failed attempts.
  if (!token) return;
  const round = ++generation;
  try {
    const next = await load();
    if (round !== generation) return;
    snapshot = next;
    failing = false;
  } catch (error) {
    if (round !== generation || signedOut(error)) return;
    failing = true;
  }
  render();
  schedule();
}

function playerState(player: Player | undefined): { key: string; cls: string } {
  if (!player) return { key: "PANEL_STATE_OFF", cls: "" };
  if (player.track && player.paused) return { key: "PANEL_STATE_PAUSED", cls: "warn" };
  if (player.track && player.playing) return { key: "PANEL_STATE_PLAYING", cls: "ok" };
  return { key: "PANEL_STATE_IDLE", cls: "" };
}

const liveOf = (guildId: string | undefined): Live | undefined => snapshot?.live.find((entry) => entry.guild.id === guildId);

function stats(current: Snapshot): HTMLElement[] {
  const { guilds, live, status } = current;
  const connected = status.lavalink.connected;
  const lavalink = el("span", { class: "stat" }, el("span", { class: `dot ${connected ? "ok" : "bad"}` }), t(connected ? "PANEL_LAVALINK_UP" : "PANEL_LAVALINK_DOWN"));
  const ping = status.pingMs >= 0 ? el("span", { class: "stat" }, t("PANEL_STAT_PING", Math.round(status.pingMs))) : null;
  return [
    el("span", { class: "stat" }, t("PANEL_STAT_SERVERS", guilds.length)),
    el("span", { class: "stat" }, t("PANEL_STAT_PLAYING", live.filter((entry) => entry.player.playing).length)),
    ...(ping ? [ping] : []),
    lavalink,
  ];
}

function renderStatus(): void {
  const status = snapshot?.status;
  byId("banner").replaceChildren(...(failing ? [el("div", { class: "banner", role: "alert" }, t("PANEL_UNREACHABLE"))] : []));
  byId("state-dot").className = `dot ${failing ? "bad" : status ? "ok" : ""}`;
  const text = failing ? t("PANEL_OFFLINE") : status ? t("PANEL_ONLINE", duration(status.uptimeMs)) : t("PANEL_CONNECTING");
  byId("state-text").textContent = text;
  byId("stats").replaceChildren(...(snapshot && !failing ? stats(snapshot) : []));
}

// Left alone when nothing changed, so an open list does not close at every refresh; what was picked stays picked.
function fillSelect(select: HTMLSelectElement, options: Option[], fallback: string | undefined): void {
  const signature = JSON.stringify(options);
  if (select.dataset.signature === signature) return;
  select.dataset.signature = signature;
  const kept = select.value;
  select.replaceChildren(...options.map((option) => Object.assign(el("option", { value: option.value }, option.label), { disabled: option.disabled })));
  const usable = options.filter((option) => !option.disabled).map((option) => option.value);
  const preferred = fallback !== undefined && usable.includes(fallback) ? fallback : usable[0];
  select.value = usable.includes(kept) ? kept : (preferred ?? "");
}

function channelOption(channel: VoiceChannel, botChannel: string | null): Option {
  const why = !channel.joinable ? t(channel.full ? "PANEL_CHANNEL_FULL" : "PANEL_CHANNEL_NO_ACCESS")
    : botChannel !== null && channel.id !== botChannel ? t("PANEL_CHANNEL_BOT_ELSEWHERE") : "";
  const label = `🔊 ${channel.name} · ${t("PANEL_LISTENERS", channel.listeners)}${why ? ` — ${why}` : ""}`;
  return { value: channel.id, label, disabled: why !== "" };
}

// Where the bot already is, else where most people are.
function defaultChannel(channels: VoiceChannel[], botChannel: string | null): string | undefined {
  if (botChannel !== null) return botChannel;
  return channels.filter((channel) => channel.joinable).sort((a, b) => b.listeners - a.listeners)[0]?.id;
}

// The voice channels of the guild the form shows, once loaded, and the bot's channel there.
function formChannels(guildId: string): { loaded: boolean; channels: VoiceChannel[]; botChannel: string | null } {
  const current = snapshot;
  const loaded = current?.channelsGuild === guildId;
  return {
    loaded,
    channels: loaded && current ? current.channels : [],
    botChannel: current?.guilds.find((guild) => guild.id === guildId)?.voiceChannelId ?? null,
  };
}

function channelHint(loaded: boolean, channels: VoiceChannel[], chosen: VoiceChannel | undefined): string {
  if (!loaded) return "";
  if (channels.length === 0) return t("PANEL_NO_CHANNELS");
  return chosen?.listeners === 0 ? t("PANEL_EMPTY_CHANNEL") : "";
}

function renderChannels(): void {
  const { loaded, channels, botChannel } = formChannels(byId<HTMLSelectElement>("play-guild").value);
  const select = byId<HTMLSelectElement>("play-channel");
  fillSelect(select, channels.map((channel) => channelOption(channel, botChannel)), defaultChannel(channels, botChannel));
  const chosen = channels.find((channel) => channel.id === select.value);
  byId("play-hint").textContent = channelHint(loaded, channels, chosen);
  byId<HTMLButtonElement>("play-go").disabled = submitting || failing || !chosen;
}

function renderForm(): void {
  const guilds = snapshot?.guilds ?? [];
  const select = byId<HTMLSelectElement>("play-guild");
  const options = guilds.map((guild) => ({ value: guild.id, label: guild.voiceChannelId ? `${guild.name} ♪` : guild.name, disabled: false }));
  fillSelect(select, options, pickedGuild(guilds));
  renderChannels();
}

function say(text: string, cls: string): void {
  const message = byId("play-msg");
  message.textContent = text;
  message.className = `msg ${cls}`;
}

async function play(event: SubmitEvent): Promise<void> {
  event.preventDefault();
  const query = byId<HTMLInputElement>("play-query");
  const text = query.value;
  const body = { query: text, next: byId<HTMLInputElement>("play-next").checked, channelId: byId<HTMLSelectElement>("play-channel").value };
  submitting = true;
  renderChannels();
  say(t("PANEL_SEARCHING"), "");
  try {
    const answer = await post(guildPath(byId<HTMLSelectElement>("play-guild").value, "play"), body);
    say(plain(answer.message ?? ""), "ok");
    // Not what was typed meanwhile.
    if (query.value === text) query.value = "";
  } catch (error) {
    if (signedOut(error)) return;
    say(explain(error), "bad");
  } finally {
    submitting = false;
  }
  await refresh();
}

// Controls carry a data-key, so the one with the keyboard focus gets it back after a rebuild.
function focusedKey(): string | undefined {
  const active = document.activeElement;
  return active instanceof HTMLElement ? active.dataset.key : undefined;
}

function refocus(key: string | undefined): void {
  if (key) document.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`)?.focus();
}

async function act(guild: Guild, action: string, body: object | undefined, control: HTMLButtonElement | HTMLInputElement): Promise<void> {
  // Signed out meanwhile (a volume change still on its timer, say): nothing to send it with.
  if (!token) return;
  const message = control.closest(".card")?.querySelector("[data-msg]");
  // Read before disabling the control, which takes the focus away from it.
  const key = document.activeElement === control ? control.dataset.key : undefined;
  control.disabled = true;
  try {
    await post(guildPath(guild.id, action), body);
    if (message) message.textContent = "";
  } catch (error) {
    if (signedOut(error)) return;
    if (message) message.textContent = explain(error);
  } finally {
    control.disabled = false;
  }
  await refresh();
  refocus(key);
}

function button(label: string, onClick: (node: HTMLButtonElement) => void, cls = ""): HTMLButtonElement {
  const node = el("button", { type: "button", class: cls }, label);
  node.addEventListener("click", () => onClick(node));
  return node;
}

function actionButton(guild: Guild, action: string, label: string, body?: object): HTMLButtonElement {
  const node = button(label, (target) => void act(guild, action, body, target));
  node.dataset.key = `${guild.id}:${action}`;
  return node;
}

// Pause and resume share one place, and one key.
function toggleButton(guild: Guild, paused: boolean): HTMLButtonElement {
  const node = paused ? actionButton(guild, "resume", `▶ ${t("PANEL_RESUME")}`) : actionButton(guild, "pause", `⏸ ${t("PANEL_PAUSE")}`);
  node.dataset.key = `${guild.id}:toggle`;
  return node;
}

function stopButton(guild: Guild): HTMLButtonElement {
  const stop = (node: HTMLButtonElement): void => {
    if (confirm(t("PANEL_STOP_CONFIRM", guild.name))) void act(guild, "stop", undefined, node);
  };
  return button(`⏹ ${t("PANEL_STOP")}`, stop, "danger");
}

// The level is sent when the slider is let go; while it moves, only the number follows it.
function volumeControl(guild: Guild, volume: number): HTMLElement {
  const input = el("input", { type: "range", min: "0", max: "100", step: "1", value: String(volume), "aria-label": t("PANEL_VOLUME") });
  input.dataset.key = `${guild.id}:volume`;
  const output = el("output", {}, percent(volume));
  let pending: ReturnType<typeof setTimeout> | undefined;
  input.addEventListener("input", () => {
    output.textContent = percent(input.value);
  });
  input.addEventListener("change", () => {
    clearTimeout(pending);
    pending = setTimeout(() => void act(guild, "volume", { level: Number(input.value) }, input), VOLUME_DELAY_MS);
  });
  return el("label", { class: "volume" }, t("PANEL_VOLUME"), input, output);
}

function pickInForm(guild: Guild): void {
  const select = byId<HTMLSelectElement>("play-guild");
  if (select.value !== guild.id) {
    select.value = guild.id;
    renderChannels();
    void refresh();
  }
  byId("play").scrollIntoView({ behavior: "smooth", block: "start" });
  byId("play-query").focus({ preventScroll: true });
}

function controls({ guild, player }: Live): HTMLElement {
  const row = el("div", { class: "controls" });
  if (player.track) {
    row.append(actionButton(guild, "back", `⏮ ${t("PANEL_PREVIOUS")}`), toggleButton(guild, player.paused), actionButton(guild, "skip", `⏭ ${t("PANEL_SKIP")}`));
  }
  row.append(
    actionButton(guild, "shuffle", `🔀 ${t("PANEL_SHUFFLE")}`),
    actionButton(guild, "loop", `🔁 ${t(LOOP_LABELS[player.loop])}`, { mode: LOOP_NEXT[player.loop] }),
    volumeControl(guild, player.volume),
    stopButton(guild),
    button(`＋ ${t("PANEL_ADD")}`, () => pickInForm(guild)),
  );
  return row;
}

function guildIcon(guild: Guild): HTMLElement {
  // The first letter of each word, by code point so an emoji stays whole.
  const initials = guild.name.split(/\s+/).map((word) => [...word][0] ?? "").slice(0, 3).join("").toUpperCase();
  const icon = httpsUrl(guild.iconUrl);
  return el("div", { class: "gicon" }, icon ? el("img", { src: icon, alt: "", loading: "lazy" }) : initials);
}

function cardHead({ guild, player, channels }: Live): HTMLElement {
  const channel = channels.find((entry) => entry.id === player.voiceChannelId);
  const where = channel ? `🔊 ${channel.name} · ${t("PANEL_LISTENERS", channel.listeners)}` : "";
  const state = playerState(player);
  return el(
    "div",
    { class: "card-head" },
    guildIcon(guild),
    el("div", { class: "gname" }, guild.name),
    el("span", { class: `badge ${state.cls}` }, t(state.key)),
    el("div", { class: "where" }, where),
  );
}

function timing(track: Track): HTMLElement[] {
  if (track.isStream) return [el("div", { class: "live" }, t("PANEL_LIVE"))];
  return [
    el("div", { class: "bar" }, el("i", { "data-bar": "" })),
    el("div", { class: "times" }, el("span", { "data-pos": "" }), el("span", {}, clock(track.durationMs))),
  ];
}

function nowPlaying({ track }: Player): HTMLElement {
  if (!track) return el("div", { class: "quiet" }, t("PANEL_IDLE_PLAYER"));
  const link = webUrl(track.uri);
  const title = link
    ? el("a", { class: "title", href: link, target: "_blank", rel: "noopener noreferrer" }, track.title)
    : el("div", { class: "title" }, track.title);
  const art = httpsUrl(track.artworkUrl);
  const info = el("div", { class: "info" }, title, track.author ? el("div", { class: "author" }, track.author) : null, ...timing(track));
  return el("div", { class: "now" }, art ? el("img", { class: "art", src: art, alt: "", loading: "lazy" }) : null, info);
}

function chips({ autoplay, track }: Player): HTMLElement {
  const source = track?.source;
  return el(
    "div",
    { class: "chips" },
    autoplay ? el("span", { class: "chip" }, t("PANEL_AUTOPLAY_ON")) : null,
    source ? el("span", { class: "chip" }, SOURCES[source] ?? source) : null,
  );
}

function upNext({ player, queue }: Live): HTMLElement | null {
  if (player.queueLength === 0) return null;
  const items = queue.slice(0, NEXT_SHOWN).map((track) =>
    el("li", {}, track.author ? `${track.title} — ${track.author}` : track.title, el("span", { class: "dur" }, track.isStream ? t("PANEL_LIVE") : clock(track.durationMs))),
  );
  const more = player.queueLength - items.length;
  return el(
    "div",
    { class: "next" },
    el("h3", {}, t("PANEL_UP_NEXT", player.queueLength)),
    el("ol", {}, ...items),
    more > 0 ? el("div", { class: "quiet" }, t("PANEL_MORE", more)) : null,
  );
}

function playerCard(entry: Live): HTMLElement {
  const message = el("div", { class: "msg bad", "data-msg": "", role: "status" });
  return el("div", { class: "card", "data-guild": entry.guild.id }, cardHead(entry), nowPlaying(entry.player), chips(entry.player), controls(entry), upNext(entry), message);
}

function guildTile(guild: Guild): HTMLElement {
  const state = playerState(liveOf(guild.id)?.player);
  return el("div", { class: "card guild" }, guildIcon(guild), el("div", { class: "gname" }, guild.name), el("span", { class: `badge ${state.cls}` }, t(state.key)));
}

// Rebuilt only when something besides the positions changed: a rebuild loses focus and a volume drag in progress.
function renderCards(current: Snapshot): void {
  const signature = JSON.stringify([current.live, current.guilds], (key, value: unknown) => (key === "positionMs" ? undefined : value));
  if (signature === drawn) return;
  drawn = signature;
  const { live, guilds } = current;
  const players = live.length ? el("div", { class: "players" }, ...live.map(playerCard)) : el("div", { class: "card quiet" }, t("PANEL_NOTHING_PLAYING"));
  const tiles = guilds.length ? el("div", { class: "guilds" }, ...guilds.map(guildTile)) : el("div", { class: "card quiet" }, t("PANEL_NO_SERVERS"));
  const focused = focusedKey();
  byId("players").replaceChildren(players);
  byId("guilds").replaceChildren(tiles);
  refocus(focused);
}

// Where the track is now: Lavalink's last position plus the time since, unless paused or cut off from the bot.
function positionNow(player: Player, track: Track, at: number): number {
  const running = player.playing && !player.paused && !failing;
  const position = player.positionMs + (running ? Date.now() - at : 0);
  return track.durationMs > 0 ? Math.min(position, track.durationMs) : position;
}

function moveBar(card: HTMLElement, current: Snapshot): void {
  const player = liveOf(card.dataset.guild)?.player;
  const track = player?.track;
  if (!player || !track || track.isStream) return;
  const position = positionNow(player, track, current.at);
  const bar = card.querySelector<HTMLElement>("[data-bar]");
  if (bar && track.durationMs > 0) bar.style.width = `${(position / track.durationMs) * 100}%`;
  const label = card.querySelector("[data-pos]");
  if (label) label.textContent = clock(position);
}

// Every second, without a request: the progress bars and the "updated" line.
function tick(): void {
  const current = snapshot;
  if (!current) return;
  for (const card of document.querySelectorAll<HTMLElement>("[data-guild]")) moveBar(card, current);
  byId("footer").textContent = t("PANEL_UPDATED", relative.format(-Math.round((Date.now() - current.at) / 1000), "second"));
}

function render(): void {
  renderStatus();
  renderForm();
  if (snapshot) renderCards(snapshot);
  tick();
}

function translatePage(): void {
  for (const node of document.querySelectorAll<HTMLElement>("[data-i18n]")) node.textContent = t(node.dataset.i18n ?? "");
  for (const node of document.querySelectorAll<HTMLInputElement>("[data-i18n-placeholder]")) node.placeholder = t(node.dataset.i18nPlaceholder ?? "");
  for (const node of document.querySelectorAll<HTMLElement>("[data-i18n-label]")) node.setAttribute("aria-label", t(node.dataset.i18nLabel ?? ""));
}

function start(): void {
  translatePage();
  byId("signin-form").addEventListener("submit", (event) => void signIn(event));
  byId("play").addEventListener("submit", (event) => void play(event));
  byId("play-guild").addEventListener("change", () => {
    renderChannels();
    void refresh();
  });
  byId("play-channel").addEventListener("change", renderChannels);
  byId("signout").addEventListener("click", () => {
    forgetToken();
    showSignIn("");
  });
  document.addEventListener("visibilitychange", () => {
    if (token && document.visibilityState === "visible") void refresh();
  });
  setInterval(tick, 1000);
  token = readStored(false) ?? readStored(true) ?? "";
  if (token) {
    showApp();
    void refresh();
  } else {
    showSignIn("");
  }
}

start();
