// BeatDock web control panel: the session, the polling and what is on screen. Embedded at build time with the
// modules next to it. Strict CSP.
import { errorKeyFor, type FetchResult, firstFailure, isOfflineResult, request, type RequestOptions } from "./api.js";
import { type ChannelView, type HistoryEntry, parseChannels, parseGuilds, parseHistory, parseQueue, parseStatus, type StatusView } from "./data.js";
import { buildDiagnostics, formatPing } from "./diagnostics.js";
import { byId, coverUrl, type Format, setLabel, setText, swapChildren } from "./dom.js";
import { pauseWhenHidden, showBackdrop, startPointerEffects } from "./effects.js";
import { agoText, renderHistory } from "./history.js";
import { createHome, type Home } from "./home.js";
import { createListen, type Listen } from "./listen.js";
import { createFeed, createLiveView, type LiveView, parseLive, placeText, type Room } from "./live.js";
import { mountMascot } from "./mascot.js";
import { createPlaces, parsePlaces, type Place, type Places } from "./places.js";
import { createPlayForm, type PlayForm } from "./play.js";
import { renderQueue } from "./queue.js";
import { renderRoom } from "./room.js";
import { formatRoute, parseRoute, type Route, viewForServer } from "./route.js";
import { type GuildView, isRecord, parsePlayer, type PlayerView, type TrackView } from "./shared.js";
import { createSidebar, type Sidebar } from "./sidebar.js";
import { createStatsCache, parseStats, renderStats, type StatsEntry, type StatsView } from "./stats.js";
import { createTransport, type Transport } from "./transport.js";

type PanelLocale = "en" | "es" | "tr" | "it" | "pt-BR";
type ThemeChoice = "system" | "light" | "dark";
type StorageArea = "local" | "session";

interface NoticeText {
  kind: "text" | "key";
  text?: string;
  key?: string;
  args?: (string | number)[];
}

interface Notice {
  tone: "info" | "success" | "error";
  text: NoticeText;
}

interface RefreshGuard {
  seq: number;
  epoch: number;
  startedAt: number;
}

type StageOutcome<T> = { kind: "ok"; value: T } | { kind: "fail"; result: FetchResult } | { kind: "stale" };

interface PanelData {
  guilds: GuildView[];
  status: StatusView;
  selectedGuildId: string | null;
  players: Map<string, PlayerView>;
  queues: Map<string, TrackView[]>;
  channels: ChannelView[];
  history: HistoryEntry[];
}

const POLL_MS = 3000;
const LIVE_POLL_MS = 1000;
const SUCCESS_MS = 4000;
const TOKEN_KEY = "beatdock.panel.token";
const REMEMBER_KEY = "beatdock.panel.remember";
const THEME_KEY = "beatdock.panel.theme";
const LANG_KEY = "beatdock.panel.lang";
const LOCALES: readonly PanelLocale[] = ["en", "es", "tr", "it", "pt-BR"];

const emptyState = () => ({
  guilds: [] as GuildView[],
  status: null as StatusView | null,
  players: new Map<string, PlayerView>(),
  playersAt: 0,
  queues: new Map<string, TrackView[]>(),
  // Null until they load for the chosen server.
  channels: null as ChannelView[] | null,
  history: null as HistoryEntry[] | null,
  lastUpdated: null as number | null,
  rooms: null as Room[] | null,
  roomsAt: 0,
});

interface Parts {
  home: Home;
  places: Places;
  live: LiveView;
  sidebar: Sidebar;
  transport: Transport;
  listen: Listen;
  play: PlayForm;
}

let state = emptyState();
let route: Route = { view: "home", guildId: null };
let parts: Parts;
let strings: Record<string, Record<string, string>> = {};
let messages: Record<string, string> = {};
let locale: PanelLocale = "en";
let theme: ThemeChoice = "system";
let token: string | null = null;
let stopped = false;
let offline = false;
let notice: Notice | null = null;
let noticeTimer: number | undefined;
let sessionEpoch = 0;
let refreshSeq = 0;
let pollTimer: number | undefined;
let liveTimer: number | undefined;
let pollBusy = false;
let signInBusy = false;

const format: Format = {
  t,
  formatAgo: (ts) => agoText(ts, Date.now(), locale),
  formatDate: (ts) => new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "short" }).format(new Date(ts)),
  formatDay: (ts) => new Intl.DateTimeFormat(locale, { day: "numeric", month: "short" }).format(new Date(ts)),
  formatHour: (hour) => new Intl.DateTimeFormat(locale, { hour: "numeric" }).format(new Date(2000, 0, 1, hour)),
  formatNumber: (value) => new Intl.NumberFormat(locale).format(value),
};
const ALL_SERVERS = "";
const stats = createStatsCache(loadStats, renderNow);
const liveFeed = createFeed((signal) => call("/api/v1/live", { signal }), receiveLive);

function call(path: string, options?: RequestOptions): Promise<FetchResult> {
  if (token === null) return Promise.resolve({ ok: false, status: 401, code: "UNAUTHORIZED" });
  return request(token, path, options);
}

async function loadStats(guildId: string): Promise<StatsView | null> {
  const result = await call(guildId === ALL_SERVERS ? "/api/v1/stats" : `/api/v1/guilds/${encodeURIComponent(guildId)}/stats`);
  return result.ok ? parseStats(result.data) : null;
}

function t(key: string, ...args: (string | number)[]): string {
  const template = messages[key] ?? strings.en?.[key] ?? key;
  return args.reduce<string>((text, arg, index) => text.replaceAll(`{${index}}`, String(arg)), template);
}

function noticeKey(key: string, ...args: (string | number)[]): NoticeText {
  return { kind: "key", key, args };
}

function noticeText(value: NoticeText): string {
  if (value.kind === "text") return value.text ?? "";
  return t(value.key ?? "", ...(value.args ?? []));
}

// A success goes away by itself; anything else stays until it is closed or replaced.
function setNotice(tone: Notice["tone"], text: NoticeText): void {
  notice = { tone, text };
  renderNotice();
}

function renderNotice(): void {
  window.clearTimeout(noticeTimer);
  byId("notice").hidden = !notice;
  setText(byId("notice-text"), notice ? noticeText(notice.text) : "");
  if (!notice) return;
  byId("notice").dataset.tone = notice.tone;
  if (notice.tone === "success") noticeTimer = window.setTimeout(closeNotice, SUCCESS_MS);
}

function closeNotice(): void {
  notice = null;
  renderNotice();
}

function setOffline(value: boolean): void {
  offline = value;
  renderConnection();
}

function storageGet(area: StorageArea, key: string): string | null {
  try {
    const storage = area === "local" ? window.localStorage : window.sessionStorage;
    return storage.getItem(key);
  } catch {
    return null;
  }
}

function storageSet(area: StorageArea, key: string, value: string): void {
  try {
    const storage = area === "local" ? window.localStorage : window.sessionStorage;
    storage.setItem(key, value);
  } catch {
    return;
  }
}

function storageRemove(area: StorageArea, key: string): void {
  try {
    const storage = area === "local" ? window.localStorage : window.sessionStorage;
    storage.removeItem(key);
  } catch {
    return;
  }
}

function loadStoredToken(): string | null {
  return storageGet("local", TOKEN_KEY) ?? storageGet("session", TOKEN_KEY);
}

function saveToken(value: string, remember: boolean): void {
  token = value;
  if (remember) {
    storageSet("local", TOKEN_KEY, value);
    storageRemove("session", TOKEN_KEY);
  } else {
    storageSet("session", TOKEN_KEY, value);
    storageRemove("local", TOKEN_KEY);
  }
  storageSet("local", REMEMBER_KEY, remember ? "1" : "0");
}

function clearStoredToken(): void {
  storageRemove("local", TOKEN_KEY);
  storageRemove("session", TOKEN_KEY);
}

function isPanelLocale(value: string): value is PanelLocale {
  return LOCALES.some((item) => item === value);
}

function matches<T extends string>(value: string | null, allowed: readonly T[]): value is T {
  return value !== null && allowed.some((item) => item === value);
}

function parseEmbeddedStrings(): Record<string, Record<string, string>> {
  const node = document.getElementById("panel-strings");
  let parsed: unknown;
  try {
    parsed = JSON.parse(node?.textContent ?? "{}");
  } catch {
    return {};
  }
  if (!isRecord(parsed)) return {};
  const result: Record<string, Record<string, string>> = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (!isRecord(value)) continue;
    const map: Record<string, string> = {};
    for (const [innerKey, innerValue] of Object.entries(value)) {
      if (typeof innerValue === "string") map[innerKey] = innerValue;
    }
    result[key] = map;
  }
  return result;
}

function applyTheme(): void {
  document.documentElement.dataset.theme = theme;
}

function readStoredTheme(): ThemeChoice {
  const stored = storageGet("local", THEME_KEY);
  return matches(stored, ["system", "light", "dark"]) ? stored : "system";
}

function readStoredLocale(): PanelLocale | null {
  const stored = storageGet("local", LANG_KEY);
  return stored !== null && isPanelLocale(stored) ? stored : null;
}

function applyStaticI18n(): void {
  document.documentElement.lang = locale;
  document.title = t("PANEL_TITLE");
  for (const node of document.querySelectorAll<HTMLElement>("[data-i18n]")) {
    const key = node.dataset.i18n;
    if (key) node.textContent = t(key);
  }
  for (const node of document.querySelectorAll<HTMLInputElement>("[data-i18n-placeholder]")) {
    const key = node.dataset.i18nPlaceholder;
    if (key) node.placeholder = t(key);
  }
  for (const node of document.querySelectorAll<HTMLElement>("[data-i18n-aria-label]")) {
    const key = node.dataset.i18nAriaLabel;
    if (key) node.ariaLabel = t(key);
  }
  for (const node of document.querySelectorAll<HTMLElement>("[data-i18n-label]")) {
    const key = node.dataset.i18nLabel;
    if (key) setLabel(node, t(key));
  }
  byId<HTMLSelectElement>("language-select").value = locale;
  byId<HTMLSelectElement>("theme-select").value = theme;
}

function chosenGuild(): GuildView | undefined {
  return state.guilds.find((guild) => guild.id === route.guildId);
}

function chosenPlayer(): PlayerView | undefined {
  return state.players.get(route.guildId ?? "");
}

function chosenQueue(): TrackView[] {
  return state.queues.get(route.guildId ?? "") ?? [];
}

function chosenRoom(): Room | undefined {
  return state.rooms?.find((room) => room.guildId === route.guildId);
}

function renderConnection(): void {
  byId("offline-banner").hidden = !offline;
  byId("connection").dataset.state = offline ? "offline" : "online";
  const ping = state.status ? `, ${formatPing(state.status.pingMs, t)}` : "";
  setText(byId("connection-text"), offline ? t("PANEL_OFFLINE_SHORT") : `${t("PANEL_CONNECTED")}${ping}`);
}

function renderView(): void {
  const { view } = route;
  byId("app").dataset.view = view;
  byId("home-view").hidden = view !== "home";
  // Beside the queue on large screens; the styles leave only the queue on small ones.
  byId("room-view").hidden = view !== "room" && view !== "queue";
  byId("stats-view").hidden = view !== "stats" && view !== "totals";
  byId("history-view").hidden = view !== "history";
}

// Where the bot is in the chosen server, or where it goes with the next song.
function channelText(): string {
  const [room, player] = [chosenRoom(), chosenPlayer()];
  if (player) return room?.channelName ?? state.channels?.find((channel) => channel.id === player.voiceChannelId)?.name ?? "";
  const next = parts.play.channel();
  if (next) return t("PANEL_PLACE_NEXT", next.name);
  return t(state.channels ? "PANEL_VOICE_NONE" : "PANEL_VOICE_LOADING");
}

// The views that ask for statistics, which are not asked for while nobody is signed in.
function statsOf(guildId: string | null): StatsEntry | undefined {
  return token === null || guildId === null ? undefined : stats.want(guildId, Date.now());
}

function renderSummaries(): void {
  const [guild, now] = [chosenGuild(), Date.now()];
  if (route.view === "home") {
    parts.live.render(state.rooms, state.roomsAt);
    parts.home.render({ rooms: state.rooms, guilds: state.guilds, guild, history: state.history, entry: statsOf(ALL_SERVERS), now });
  }
  if (route.view === "totals") renderStats({ route, guild, entry: statsOf(ALL_SERVERS), now }, format);
  if (route.view === "stats") renderStats({ route, guild, entry: statsOf(route.guildId), now }, format);
}

// What changes every second.
function renderNow(): void {
  const [guild, player, room] = [chosenGuild(), chosenPlayer(), chosenRoom()];
  parts.play.render({ guildId: guild?.id ?? null, needsChannel: !player, channels: state.channels });
  parts.sidebar.render({ route, guilds: state.guilds, players: state.players, place: channelText() });
  renderSummaries();
  renderRoom({ guild, player, room, queue: chosenQueue(), elapsedMs: Date.now() - state.playersAt, loaded: state.lastUpdated !== null }, t);
  parts.transport.render({ guild, player, fetchedAt: state.playersAt, place: room ? placeText(room) : guild?.name ?? "" });
  parts.places.render();
  byId("app").dataset.idle = String(!player?.track);
  byId("app").dataset.quiet = String(state.rooms?.length === 0);
  showBackdrop(byId("backdrop"), coverUrl(player?.track));
}

// After the view, whose layout decides where the player is.
function renderListen(): void {
  parts.listen.render({ guild: chosenGuild(), player: chosenPlayer(), fetchedAt: state.playersAt });
}

function renderSettings(): void {
  byId("signed-in-settings").hidden = token === null;
  setText(byId("last-updated"), state.lastUpdated === null ? "" : t("PANEL_UPDATED_AT", format.formatDate(state.lastUpdated)));
  swapChildren(byId("diagnostics"), buildDiagnostics(state.status, format));
}

function renderAll(): void {
  byId("gate").hidden = token !== null;
  byId("app").hidden = token === null;
  renderNow();
  renderView();
  renderConnection();
  renderQueue({ guildId: route.guildId, tracks: chosenQueue() }, t, (guildId, index) => {
    void performAction(guildId, "jump", { index });
  });
  renderHistory(chosenGuild(), state.history, format);
  renderSettings();
  renderListen();
  renderNotice();
}

// An element that is no longer on screen cannot keep the focus.
function keepFocus(): void {
  const active = document.activeElement;
  if (active && active !== document.body && active.checkVisibility()) return;
  byId("main-content").focus({ preventScroll: true });
}

function showRoute(next: Route): void {
  const moved = next.view !== route.view;
  const changed = next.guildId !== null && next.guildId !== route.guildId;
  route = { view: next.view, guildId: next.guildId ?? route.guildId };
  if (changed) {
    state.channels = null;
    state.history = null;
  }
  renderAll();
  if (changed) document.querySelectorAll(".view, .queue-list").forEach((node) => node.scrollTo(0, 0));
  if (moved) keepFocus();
  if (changed) void refresh();
}

// An address that is not one of the panel's keeps the current view.
function readAddress(): void {
  const next = parseRoute(window.location.hash);
  if (next && token !== null) showRoute(next);
}

function malformedResult(): FetchResult {
  return { ok: false, status: 0, code: "UNREACHABLE" };
}

function isCurrent(guard: RefreshGuard): boolean {
  return guard.seq === refreshSeq && guard.epoch === sessionEpoch && token !== null && !stopped;
}

function pickGuild(guilds: GuildView[]): string | null {
  if (guilds.some((guild) => guild.id === route.guildId)) return route.guildId;
  const playing = guilds.find((guild) => guild.playing || guild.voiceChannelId !== null);
  return (playing ?? guilds[0])?.id ?? null;
}

async function loadBase(guard: RefreshGuard): Promise<StageOutcome<{ guilds: GuildView[]; status: StatusView }>> {
  const results = await Promise.all([call("/api/v1/guilds"), call("/api/v1/status")]);
  if (!isCurrent(guard)) return { kind: "stale" };
  const failure = firstFailure(results);
  if (failure) return { kind: "fail", result: failure };
  const guilds = parseGuilds(results[0]?.data);
  const status = parseStatus(results[1]?.data);
  if (!guilds || !status) return { kind: "fail", result: malformedResult() };
  return { kind: "ok", value: { guilds, status } };
}

async function loadPlayers(guilds: GuildView[], guard: RefreshGuard): Promise<StageOutcome<Map<string, PlayerView>>> {
  const results = await Promise.all(guilds.map((guild) => call(`/api/v1/guilds/${encodeURIComponent(guild.id)}/player`)));
  if (!isCurrent(guard)) return { kind: "stale" };
  const failure = firstFailure(results);
  if (failure) return { kind: "fail", result: failure };
  const players = new Map<string, PlayerView>();
  results.forEach((result, index) => {
    const guild = guilds[index];
    if (!guild || !result.ok) return;
    const player = parsePlayer(result.data);
    if (player) players.set(guild.id, player);
  });
  return { kind: "ok", value: players };
}

async function loadQueues(guilds: GuildView[], players: Map<string, PlayerView>, guard: RefreshGuard): Promise<StageOutcome<Map<string, TrackView[]>>> {
  const targets = guilds.filter((guild) => players.has(guild.id));
  if (targets.length === 0) return { kind: "ok", value: new Map<string, TrackView[]>() };
  const results = await Promise.all(targets.map((guild) => call(`/api/v1/guilds/${encodeURIComponent(guild.id)}/queue`)));
  if (!isCurrent(guard)) return { kind: "stale" };
  const failure = firstFailure(results);
  if (failure) return { kind: "fail", result: failure };
  const queues = new Map<string, TrackView[]>();
  results.forEach((result, index) => {
    const guild = targets[index];
    if (!guild || !result.ok) return;
    const tracks = parseQueue(result.data);
    if (tracks) queues.set(guild.id, tracks);
  });
  return { kind: "ok", value: queues };
}

async function loadSelectedGuild(selectedId: string | null, guard: RefreshGuard): Promise<StageOutcome<{ channels: ChannelView[]; history: HistoryEntry[] }>> {
  if (selectedId === null) return { kind: "ok", value: { channels: [], history: [] } };
  const base = `/api/v1/guilds/${encodeURIComponent(selectedId)}`;
  const results = await Promise.all([call(`${base}/channels`), call(`${base}/history`)]);
  if (!isCurrent(guard)) return { kind: "stale" };
  const failure = firstFailure(results);
  if (failure) return { kind: "fail", result: failure };
  return {
    kind: "ok",
    value: {
      channels: parseChannels(results[0]?.data) ?? [],
      history: parseHistory(results[1]?.data) ?? [],
    },
  };
}

async function loadPanelData(guard: RefreshGuard): Promise<StageOutcome<PanelData>> {
  const base = await loadBase(guard);
  if (base.kind !== "ok") return base;
  const players = await loadPlayers(base.value.guilds, guard);
  if (players.kind !== "ok") return players;
  const queues = await loadQueues(base.value.guilds, players.value, guard);
  if (queues.kind !== "ok") return queues;
  const selectedGuildId = pickGuild(base.value.guilds);
  const selected = await loadSelectedGuild(selectedGuildId, guard);
  if (selected.kind !== "ok") return selected;
  return {
    kind: "ok",
    value: {
      guilds: base.value.guilds,
      status: base.value.status,
      selectedGuildId,
      players: players.value,
      queues: queues.value,
      channels: selected.value.channels,
      history: selected.value.history,
    },
  };
}

// Answers of /live are newer than a player asked for before them.
function mergeRooms(): void {
  for (const { guildId, player } of state.rooms ?? []) state.players.set(guildId, player);
  state.playersAt = state.roomsAt;
}

function applyRefresh(data: PanelData, startedAt: number): void {
  const now = Date.now();
  state = { ...state, ...data, playersAt: now, lastUpdated: now };
  if (state.roomsAt > startedAt) mergeRooms();
  offline = false;
  if (route.guildId !== data.selectedGuildId) {
    route.guildId = data.selectedGuildId;
    window.history.replaceState(null, "", formatRoute(route));
  }
  renderAll();
}

function handleRefreshFailure(result: FetchResult): void {
  if (result.status === 401) {
    endSession({ tone: "error", text: noticeKey("PANEL_ERROR_UNAUTHORIZED") });
    return;
  }
  if (result.status === 429) {
    stopped = true;
    stopPolling();
    setNotice("error", noticeKey("PANEL_ERROR_LOCKED_OUT", result.retryAfter ?? 0));
    return;
  }
  if (isOfflineResult(result)) {
    setOffline(true);
    return;
  }
  setNotice("error", noticeKey(errorKeyFor(result.code)));
}

async function refresh(): Promise<void> {
  if (!token || stopped) return;
  // An answer asked for before now could undo what this one brings.
  liveFeed.cancel();
  const guard: RefreshGuard = { seq: ++refreshSeq, epoch: sessionEpoch, startedAt: Date.now() };
  const outcome = await loadPanelData(guard);
  if (!isCurrent(guard)) return;
  if (outcome.kind === "fail") {
    handleRefreshFailure(outcome.result);
    return;
  }
  if (outcome.kind !== "ok") return;
  applyRefresh(outcome.value, guard.startedAt);
  pollLive();
}

// A track or queue that changed from Discord: the rest of what is on screen has to follow.
const roomsLook = (rooms: Room[] | null): string =>
  JSON.stringify(rooms?.map(({ guildId, player }) => [guildId, player.voiceChannelId, player.track.title, player.track.uri, player.queueLength]));

function receiveLive(result: FetchResult): void {
  const rooms = result.ok ? parseLive(result.data) : null;
  if (!rooms) {
    handleRefreshFailure(result.ok ? malformedResult() : result);
    return;
  }
  const changed = state.rooms !== null && roomsLook(rooms) !== roomsLook(state.rooms);
  state.rooms = rooms;
  state.roomsAt = Date.now();
  mergeRooms();
  renderNow();
  renderListen();
  if (changed) void refresh();
}

// "Listen here" keeps following the server from a hidden tab.
function pollLive(): void {
  if ((document.visibilityState === "visible" || parts.listen.isOpen()) && token && !stopped) void liveFeed.poll();
}

function startPolling(): void {
  stopPolling();
  pollTimer = window.setInterval(() => {
    if (document.visibilityState !== "visible" || !token || stopped || pollBusy) return;
    pollBusy = true;
    void refresh().finally(() => {
      pollBusy = false;
    });
  }, POLL_MS);
  liveTimer = window.setInterval(pollLive, LIVE_POLL_MS);
}

function stopPolling(): void {
  window.clearInterval(pollTimer);
  window.clearInterval(liveTimer);
  pollTimer = undefined;
  liveFeed.cancel();
  pollBusy = false;
}

function handleActionFailure(result: FetchResult): void {
  if (result.status === 401) {
    endSession({ tone: "error", text: noticeKey("PANEL_ERROR_UNAUTHORIZED") });
    return;
  }
  if (result.status === 429) {
    stopped = true;
    stopPolling();
    setNotice("error", noticeKey("PANEL_ERROR_LOCKED_OUT", result.retryAfter ?? 0));
    return;
  }
  if (isOfflineResult(result)) setOffline(true);
  setNotice("error", noticeKey(errorKeyFor(result.code)));
}

async function runAction(path: string, body?: Record<string, unknown>): Promise<FetchResult | null> {
  if (!token) return null;
  const epoch = sessionEpoch;
  const result = await call(path, { method: "POST", body });
  if (epoch !== sessionEpoch || !token) return null;
  if (result.ok) {
    const data = isRecord(result.data) ? result.data : {};
    const message = typeof data.message === "string" && data.message.length > 0 ? data.message : t("PANEL_DONE");
    // Bot messages are written for Discord; the panel shows plain text.
    const text = message.replace(/\*\*(.+?)\*\*/g, "$1").replace(/__(.+?)__/g, "$1");
    setNotice("success", { kind: "text", text });
    void refresh();
  } else {
    handleActionFailure(result);
  }
  return result;
}

function performAction(guildId: string, action: string, body?: Record<string, unknown>): Promise<FetchResult | null> {
  return runAction(`/api/v1/guilds/${encodeURIComponent(guildId)}/${action}`, body);
}

function endSession(nextNotice: Notice | null): void {
  sessionEpoch++;
  refreshSeq++;
  stopped = true;
  token = null;
  clearStoredToken();
  stopPolling();
  state = emptyState();
  stats.clear();
  parts.play.reset();
  parts.transport.reset();
  for (const dialog of document.querySelectorAll("dialog")) dialog.close();
  offline = false;
  notice = nextNotice;
  renderAll();
  const input = byId<HTMLInputElement>("token-input");
  input.value = "";
  input.focus({ preventScroll: true });
}

async function signIn(candidate: string, remember: boolean): Promise<void> {
  const result = await request(candidate, "/api/v1/guilds");
  if (result.ok) {
    saveToken(candidate, remember);
    sessionEpoch++;
    stopped = false;
    offline = false;
    notice = null;
    state = emptyState();
    byId<HTMLInputElement>("token-input").value = "";
    startPolling();
    showRoute(parseRoute(window.location.hash) ?? route);
    void refresh();
    return;
  }
  if (result.status === 429) {
    setNotice("error", noticeKey("PANEL_ERROR_LOCKED_OUT", result.retryAfter ?? 0));
    return;
  }
  if (result.status === 401) {
    setNotice("error", noticeKey("PANEL_ERROR_UNAUTHORIZED"));
    return;
  }
  setNotice("error", noticeKey(errorKeyFor(result.code)));
}

function handleSignIn(event: Event): void {
  event.preventDefault();
  if (signInBusy) return;
  const input = byId<HTMLInputElement>("token-input");
  const candidate = input.value.trim();
  if (!candidate) {
    setNotice("error", noticeKey("PANEL_TOKEN_REQUIRED"));
    input.focus({ preventScroll: true });
    return;
  }
  signInBusy = true;
  const submit = byId<HTMLButtonElement>("sign-in-submit");
  submit.setAttribute("aria-busy", "true");
  setNotice("info", noticeKey("PANEL_SIGNING_IN"));
  void signIn(candidate, byId<HTMLInputElement>("remember-input").checked).finally(() => {
    signInBusy = false;
    submit.removeAttribute("aria-busy");
  });
}

function setLocale(value: string): void {
  if (!isPanelLocale(value) || value === locale) return;
  locale = value;
  storageSet("local", LANG_KEY, value);
  messages = strings[locale] ?? strings.en ?? {};
  applyStaticI18n();
  renderAll();
}

function handleLanguageChange(event: Event): void {
  const target = event.currentTarget;
  if (target instanceof HTMLSelectElement) setLocale(target.value);
}

function handleThemeChange(event: Event): void {
  const target = event.currentTarget;
  if (!(target instanceof HTMLSelectElement) || !matches(target.value, ["system", "light", "dark"])) return;
  theme = target.value;
  storageSet("local", THEME_KEY, theme);
  applyTheme();
}

function manualRefresh(): void {
  if (!token) return;
  stopped = false;
  if (pollTimer === undefined) startPolling();
  void refresh();
}

function onVisibilityChange(): void {
  if (document.visibilityState === "visible" && token && !stopped) void refresh();
}

function bindDialogs(): void {
  const settings = byId<HTMLDialogElement>("settings");
  for (const button of document.querySelectorAll(".open-settings")) button.addEventListener("click", () => settings.showModal());
  byId("settings-close").addEventListener("click", () => settings.close());
  for (const dialog of document.querySelectorAll("dialog")) {
    // The content fills the dialog, so only the area around it answers here.
    dialog.addEventListener("click", (event) => {
      if (event.target === dialog) dialog.close();
    });
  }
}

function bindStaticEvents(): void {
  bindDialogs();
  byId("home-find").addEventListener("click", () => byId("query-input").focus());
  byId("sign-in-form").addEventListener("submit", handleSignIn);
  byId("clear-btn").addEventListener("click", () => {
    if (route.guildId !== null) void performAction(route.guildId, "clear");
  });
  byId("language-select").addEventListener("change", handleLanguageChange);
  byId("theme-select").addEventListener("change", handleThemeChange);
  byId("refresh-btn").addEventListener("click", manualRefresh);
  byId("notice-close").addEventListener("click", closeNotice);
  byId("sign-out-btn").addEventListener("click", () => {
    endSession({ tone: "info", text: noticeKey("PANEL_SIGNED_OUT") });
  });
  // A plain jump would replace the view kept in the address.
  byId("skip-link").addEventListener("click", (event) => {
    event.preventDefault();
    byId(token ? "main-content" : "token-input").focus();
  });
  window.addEventListener("hashchange", readAddress);
  document.addEventListener("visibilitychange", onVisibilityChange);
  window.setInterval(() => {
    const now = Date.now();
    parts.live.tick(now);
    parts.transport.tick(now);
  }, 1000);
}

function receivePlaces(result: FetchResult): Place[] | null {
  const places = result.ok ? parsePlaces(result.data) : null;
  if (!places) handleRefreshFailure(result.ok ? malformedResult() : result);
  return places;
}

// Takes the place of the open panel in the history.
function choosePlace(guildId: string, channelId: string | null): void {
  if (channelId !== null) parts.play.choose(guildId, channelId);
  const next: Route = { view: viewForServer(route.view), guildId };
  window.history.replaceState(null, "", formatRoute(next));
  showRoute(next);
}

function createParts(): Parts {
  return {
    home: createHome(format),
    places: createPlaces({
      t,
      load: (signal) => call("/api/v1/channels", { signal }),
      receive: receivePlaces,
      now: () => ({ guildId: route.guildId, chosenId: parts.play.channel()?.id ?? null, players: state.players }),
      choose: choosePlace,
    }),
    live: createLiveView(t),
    sidebar: createSidebar(t),
    transport: createTransport(t, performAction),
    listen: createListen(t, () => setNotice("info", noticeKey("PANEL_LISTEN_ONLY_YOUTUBE"))),
    play: createPlayForm({
      onIncomplete: () => setNotice("error", noticeKey("PANEL_PLAY_REQUIRED")),
      onPlay: async (guildId, body) => {
        setNotice("info", noticeKey("PANEL_WORKING"));
        return (await performAction(guildId, "play", body))?.ok === true;
      },
    }),
  };
}

function bootstrap(): void {
  strings = parseEmbeddedStrings();
  const pageLocale = document.documentElement.lang;
  locale = readStoredLocale() ?? (isPanelLocale(pageLocale) ? pageLocale : "en");
  messages = strings[locale] ?? strings.en ?? {};
  theme = readStoredTheme();
  applyTheme();
  token = loadStoredToken();
  const remember = byId<HTMLInputElement>("remember-input");
  remember.checked = storageGet("local", REMEMBER_KEY) === "1" || storageGet("local", TOKEN_KEY) !== null;
  parts = createParts();
  bindStaticEvents();
  applyStaticI18n();
  route = parseRoute(window.location.hash) ?? route;
  renderAll();
  mountMascot(byId("gate-mascot"));
  startPointerEffects();
  pauseWhenHidden();
  if (token) {
    startPolling();
    void refresh();
  }
}

bootstrap();
