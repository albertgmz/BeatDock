// BeatDock web control panel browser script. Self-contained: no imports, embedded at build time, strict CSP.
type PanelLocale = "en" | "es" | "tr" | "it" | "pt-BR";
type ThemeChoice = "system" | "light" | "dark";
type LoopMode = "off" | "track" | "queue";
type StorageArea = "local" | "session";

interface TrackView {
  title: string;
  author: string | null;
  uri: string | null;
  source: string | null;
  durationMs: number;
  isStream: boolean;
  requesterId: string | null;
  artworkUrl: string | null;
}

interface PlayerView {
  voiceChannelId: string | null;
  playing: boolean;
  paused: boolean;
  volume: number;
  loop: LoopMode;
  autoplay: boolean;
  positionMs: number;
  track: TrackView | null;
  queueLength: number;
}

interface GuildView {
  id: string;
  name: string;
  playing: boolean;
  iconUrl: string | null;
  voiceChannelId: string | null;
}

interface ChannelView {
  id: string;
  name: string;
  listeners: number;
  full: boolean;
  joinable: boolean;
}

interface HistoryEntry {
  title: string;
  author: string;
  uri: string | null;
  source: string | null;
  durationMs: number;
  autoplay: boolean;
  playedAt: number;
}

interface LavalinkStats {
  players: number;
  playingPlayers: number;
  uptimeMs: number;
  memoryUsedBytes: number;
  memoryAllocatedBytes: number;
  lavalinkLoad: number;
  systemLoad: number;
}

interface PluginMismatch {
  name: string;
  expected: string;
  actual: string | null;
}

interface LavalinkView {
  mode: "local" | "public";
  address: string | null;
  connected: boolean;
  version: string | null;
  stats: LavalinkStats | "pending" | null;
  plugins: PluginMismatch[] | null;
}

interface PotStatus {
  lastSuccessAt: number | null;
  lastError: { at: number; message: string } | null;
}

interface StatusView {
  uptimeMs: number;
  bunVersion: string;
  rssBytes: number;
  heapUsedBytes: number;
  pingMs: number;
  guilds: number;
  activePlayers: number;
  loopLagMs: number;
  lavalink: LavalinkView;
  poToken: PotStatus | undefined;
}

interface FetchResult {
  ok: boolean;
  status: number;
  data?: unknown;
  code?: string;
  message?: string;
  retryAfter?: number;
}

interface RequestOptions {
  method?: "GET" | "POST";
  body?: Record<string, unknown>;
  token?: string;
}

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
const VOLUME_DEBOUNCE_MS = 400;
const TOKEN_KEY = "beatdock.panel.token";
const REMEMBER_KEY = "beatdock.panel.remember";
const THEME_KEY = "beatdock.panel.theme";
const LANG_KEY = "beatdock.panel.lang";
const LOCALES: readonly PanelLocale[] = ["en", "es", "tr", "it", "pt-BR"];
const LOOP_LABEL_KEYS: Record<LoopMode, string> = {
  off: "PANEL_LOOP_OFF",
  track: "PANEL_LOOP_TRACK",
  queue: "PANEL_LOOP_QUEUE",
};
const ERROR_KEYS: Record<string, string> = {
  UNAUTHORIZED: "PANEL_ERROR_UNAUTHORIZED",
  LOCKED_OUT: "PANEL_ERROR_LOCKED_OUT",
  UNREACHABLE: "PANEL_ERROR_UNREACHABLE",
  NO_PLAYER: "PANEL_ERROR_NO_PLAYER",
  OTHER_VOICE_CHANNEL: "PANEL_ERROR_OTHER_VOICE_CHANNEL",
  CHANNEL_NOT_JOINABLE: "PANEL_ERROR_CHANNEL_NOT_JOINABLE",
  UNKNOWN_CHANNEL: "PANEL_ERROR_UNKNOWN_CHANNEL",
  PLAYER_GONE: "PANEL_ERROR_PLAYER_GONE",
  LAVALINK_ERROR: "PANEL_ERROR_LAVALINK_ERROR",
  LAVALINK_TIMEOUT: "PANEL_ERROR_LAVALINK_TIMEOUT",
  LAVALINK_UNAVAILABLE: "PANEL_ERROR_LAVALINK_UNAVAILABLE",
  NO_RESULTS: "PANEL_ERROR_NO_RESULTS",
  QUERY_NOT_ALLOWED: "PANEL_ERROR_QUERY_NOT_ALLOWED",
  NOTHING_PLAYING: "PANEL_ERROR_NOTHING_PLAYING",
  QUEUE_EMPTY: "PANEL_ERROR_QUEUE_EMPTY",
  ALREADY_PAUSED: "PANEL_ERROR_ALREADY_PAUSED",
  ALREADY_PLAYING: "PANEL_ERROR_ALREADY_PLAYING",
  AUTOPLAY_BLOCKS_ACTION: "PANEL_ERROR_AUTOPLAY_BLOCKS_ACTION",
  NO_PREVIOUS_SONG: "PANEL_ERROR_NO_PREVIOUS_SONG",
  QUEUE_JUMP_INVALID: "PANEL_ERROR_QUEUE_JUMP_INVALID",
  UNKNOWN_GUILD: "PANEL_ERROR_UNKNOWN_GUILD",
};

const state = {
  guilds: [] as GuildView[],
  status: null as StatusView | null,
  players: new Map<string, PlayerView>(),
  queues: new Map<string, TrackView[]>(),
  channels: [] as ChannelView[],
  channelsGuildId: null as string | null,
  channelsLoading: false,
  history: [] as HistoryEntry[],
  historyGuildId: null as string | null,
  selectedGuildId: null as string | null,
  selectedChannels: new Map<string, string>(),
  lastUpdated: null as number | null,
};

const playerFetchedAt = new Map<string, number>();
const volumeDrafts = new Map<string, number>();
const volumeTimers = new Map<string, number>();

let strings: Record<string, Record<string, string>> = {};
let messages: Record<string, string> = {};
let locale: PanelLocale = "en";
let theme: ThemeChoice = "system";
let token: string | null = null;
let stopped = false;
let offline = false;
let notice: Notice | null = null;
let sessionEpoch = 0;
let refreshSeq = 0;
let pollTimer: number | undefined;
let pollBusy = false;
let playInFlight = false;
let signInBusy = false;
let confirmStopGuild: string | null = null;

function byId<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing #${id}`);
  return node as T;
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function actionButton(label: string, focusKey: string, onClick: () => void, className = "btn"): HTMLButtonElement {
  const button = element("button", className, label);
  button.type = "button";
  button.dataset.focusKey = focusKey;
  button.addEventListener("click", onClick);
  return button;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function numberOf(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function clampVolume(value: number): number {
  return Math.max(0, Math.min(100, Math.trunc(value)));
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

function setNotice(tone: Notice["tone"], text: NoticeText): void {
  notice = { tone, text };
  renderNotice();
}

function renderNotice(): void {
  const node = byId<HTMLDivElement>("notice");
  if (!notice) {
    node.hidden = true;
    node.textContent = "";
    return;
  }
  node.hidden = false;
  node.dataset.tone = notice.tone;
  node.textContent = noticeText(notice.text);
}

function setOffline(value: boolean): void {
  offline = value;
  byId<HTMLDivElement>("offline-banner").hidden = !value || token === null;
  renderHeader();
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

function safeUrl(value: string | null | undefined, httpsOnly: boolean): string | null {
  if (!value || !URL.canParse(value)) return null;
  const url = new URL(value);
  if (url.protocol === "https:") return url.href;
  return !httpsOnly && url.protocol === "http:" ? url.href : null;
}

function parseTrack(value: unknown): TrackView | null {
  if (!isRecord(value) || typeof value.title !== "string") return null;
  return {
    title: value.title,
    author: typeof value.author === "string" ? value.author : null,
    uri: typeof value.uri === "string" ? value.uri : null,
    source: typeof value.source === "string" ? value.source : null,
    durationMs: Math.max(0, numberOf(value.durationMs)),
    isStream: value.isStream === true,
    requesterId: typeof value.requesterId === "string" ? value.requesterId : null,
    artworkUrl: typeof value.artworkUrl === "string" ? value.artworkUrl : null,
  };
}

function parseGuilds(data: unknown): GuildView[] | null {
  if (!isRecord(data) || !Array.isArray(data.guilds)) return null;
  const guilds: GuildView[] = [];
  for (const item of data.guilds) {
    if (!isRecord(item) || typeof item.id !== "string" || typeof item.name !== "string") return null;
    guilds.push({
      id: item.id,
      name: item.name,
      playing: item.playing === true,
      iconUrl: typeof item.iconUrl === "string" ? item.iconUrl : null,
      voiceChannelId: typeof item.voiceChannelId === "string" ? item.voiceChannelId : null,
    });
  }
  return guilds;
}

function parseChannel(value: unknown): ChannelView | null {
  if (!isRecord(value) || typeof value.id !== "string" || typeof value.name !== "string") return null;
  return {
    id: value.id,
    name: value.name,
    listeners: Math.max(0, Math.floor(numberOf(value.listeners))),
    full: value.full === true,
    joinable: value.joinable === true,
  };
}

function parseChannels(data: unknown): ChannelView[] | null {
  if (!isRecord(data) || !Array.isArray(data.channels)) return null;
  const channels: ChannelView[] = [];
  for (const item of data.channels) {
    const channel = parseChannel(item);
    if (channel) channels.push(channel);
  }
  return channels;
}

function parsePlayer(data: unknown): PlayerView | null {
  if (!isRecord(data)) return null;
  if (data.player === null || data.player === undefined) return null;
  if (!isRecord(data.player)) return null;
  const player = data.player;
  const loop: LoopMode = player.loop === "track" || player.loop === "queue" ? player.loop : "off";
  return {
    voiceChannelId: typeof player.voiceChannelId === "string" ? player.voiceChannelId : null,
    playing: player.playing === true,
    paused: player.paused === true,
    volume: clampVolume(numberOf(player.volume, 100)),
    loop,
    autoplay: player.autoplay === true,
    positionMs: Math.max(0, numberOf(player.positionMs)),
    track: parseTrack(player.track),
    queueLength: Math.max(0, Math.floor(numberOf(player.queueLength))),
  };
}

function parseQueue(data: unknown): TrackView[] | null {
  if (!isRecord(data) || !Array.isArray(data.tracks)) return null;
  const tracks: TrackView[] = [];
  for (const item of data.tracks) {
    const track = parseTrack(item);
    if (track) tracks.push(track);
  }
  return tracks;
}

function parseHistory(data: unknown): HistoryEntry[] | null {
  if (!isRecord(data) || !Array.isArray(data.tracks)) return null;
  const entries: HistoryEntry[] = [];
  for (const item of data.tracks) {
    if (!isRecord(item) || typeof item.title !== "string") continue;
    entries.push({
      title: item.title,
      author: typeof item.author === "string" ? item.author : "",
      uri: typeof item.uri === "string" ? item.uri : null,
      source: typeof item.source === "string" ? item.source : null,
      durationMs: Math.max(0, numberOf(item.durationMs)),
      autoplay: item.autoplay === true,
      playedAt: numberOf(item.playedAt),
    });
  }
  return entries;
}

function parseStats(value: unknown): LavalinkStats | "pending" | null {
  if (value === "pending") return "pending";
  if (!isRecord(value)) return null;
  return {
    players: numberOf(value.players),
    playingPlayers: numberOf(value.playingPlayers),
    uptimeMs: numberOf(value.uptimeMs),
    memoryUsedBytes: numberOf(value.memoryUsedBytes),
    memoryAllocatedBytes: numberOf(value.memoryAllocatedBytes),
    lavalinkLoad: numberOf(value.lavalinkLoad),
    systemLoad: numberOf(value.systemLoad),
  };
}

function parsePlugin(value: unknown): PluginMismatch | null {
  if (!isRecord(value) || typeof value.name !== "string" || typeof value.expected !== "string") return null;
  return {
    name: value.name,
    expected: value.expected,
    actual: typeof value.actual === "string" ? value.actual : null,
  };
}

function parsePlugins(value: unknown): PluginMismatch[] | null {
  if (value === null) return null;
  if (!Array.isArray(value)) return [];
  const plugins: PluginMismatch[] = [];
  for (const item of value) {
    const plugin = parsePlugin(item);
    if (plugin) plugins.push(plugin);
  }
  return plugins;
}

function parseLavalink(value: unknown): LavalinkView | null {
  if (!isRecord(value)) return null;
  return {
    mode: value.mode === "public" ? "public" : "local",
    address: typeof value.address === "string" ? value.address : null,
    connected: value.connected === true,
    version: typeof value.version === "string" ? value.version : null,
    stats: parseStats(value.stats),
    plugins: parsePlugins(value.plugins),
  };
}

function parsePot(value: unknown): PotStatus | undefined {
  if (!isRecord(value)) return undefined;
  const error = isRecord(value.lastError) && typeof value.lastError.at === "number" && typeof value.lastError.message === "string"
    ? { at: value.lastError.at, message: value.lastError.message }
    : null;
  return {
    lastSuccessAt: typeof value.lastSuccessAt === "number" ? value.lastSuccessAt : null,
    lastError: error,
  };
}

function parseStatus(data: unknown): StatusView | null {
  if (!isRecord(data) || typeof data.uptimeMs !== "number" || typeof data.pingMs !== "number") return null;
  const lavalink = parseLavalink(data.lavalink);
  if (!lavalink) return null;
  return {
    uptimeMs: data.uptimeMs,
    bunVersion: typeof data.bunVersion === "string" ? data.bunVersion : "?",
    rssBytes: numberOf(data.rssBytes),
    heapUsedBytes: numberOf(data.heapUsedBytes),
    pingMs: data.pingMs,
    guilds: numberOf(data.guilds),
    activePlayers: numberOf(data.activePlayers),
    loopLagMs: numberOf(data.loopLagMs),
    lavalink,
    poToken: parsePot(data.poToken),
  };
}

function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "0:00";
  const total = Math.floor(ms / 1000);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const ss = String(seconds).padStart(2, "0");
  if (hours > 0) return `${hours}:${String(minutes).padStart(2, "0")}:${ss}`;
  return `${minutes}:${ss}`;
}

function formatUptime(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const parts = [days > 0 ? `${days}d` : "", hours > 0 ? `${hours}h` : "", minutes > 0 ? `${minutes}m` : ""];
  return [...parts.filter(Boolean), `${total % 60}s`].join(" ");
}

function formatPing(pingMs: number): string {
  return pingMs < 0 ? t("PANEL_PING_UNKNOWN") : t("PANEL_PING_MS", Math.round(pingMs));
}

function formatMegabytes(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function formatTime(ts: number): string {
  return new Intl.DateTimeFormat(locale, { timeStyle: "medium" }).format(new Date(ts));
}

function formatDateTime(ts: number): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "short" }).format(new Date(ts));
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
    if (key) node.setAttribute("aria-label", t(key));
  }
  byId<HTMLSelectElement>("language-select").value = locale;
  byId<HTMLSelectElement>("theme-select").value = theme;
}

function restoreFocus(container: HTMLElement, key: string): void {
  const target = [...container.querySelectorAll<HTMLElement>("[data-focus-key]")].find((node) => node.dataset.focusKey === key);
  if (target) target.focus({ preventScroll: true });
}

// Nodes that did not change stay attached, so focus, scroll position and a click in progress survive a poll.
function swapChildren(container: HTMLElement, nodes: Node[]): void {
  const active = document.activeElement;
  const key = active instanceof HTMLElement && container.contains(active) ? active.dataset.focusKey : undefined;
  const previous = [...container.childNodes];
  const next = nodes.map((node, index) => {
    const old = previous[index];
    return old?.isEqualNode(node) ? old : node;
  });
  const kept = new Set<Node>(next);
  for (const old of previous) {
    if (!kept.has(old)) old.remove();
  }
  next.forEach((node, index) => {
    const current = container.childNodes[index] ?? null;
    if (current !== node) container.insertBefore(node, current);
  });
  if (key && document.activeElement !== active) restoreFocus(container, key);
}

function renderHeader(): void {
  const status = state.status;
  byId<HTMLElement>("stat-uptime").textContent = status ? formatUptime(status.uptimeMs) : "—";
  byId<HTMLElement>("stat-ping").textContent = status ? formatPing(status.pingMs) : "—";
  byId<HTMLElement>("stat-guilds").textContent = status ? String(status.guilds) : String(state.guilds.length);
  byId<HTMLElement>("stat-players").textContent = status ? String(status.activePlayers) : String(state.players.size);
  const updated = byId<HTMLElement>("last-updated");
  updated.hidden = state.lastUpdated === null;
  updated.textContent = state.lastUpdated === null ? "" : t("PANEL_UPDATED_AT", formatTime(state.lastUpdated));
  const badge = byId<HTMLSpanElement>("conn-badge");
  badge.hidden = token === null;
  badge.dataset.state = offline ? "offline" : "online";
  byId<HTMLSpanElement>("conn-text").textContent = token === null ? "" : t(offline ? "PANEL_OFFLINE_SHORT" : "PANEL_CONNECTED");
}

function renderAuthVisibility(): void {
  const signedIn = token !== null;
  byId<HTMLElement>("sign-in-card").hidden = signedIn;
  byId<HTMLElement>("app").hidden = !signedIn;
  byId<HTMLButtonElement>("sign-out-btn").hidden = !signedIn;
  byId<HTMLButtonElement>("refresh-btn").disabled = !signedIn;
  byId<HTMLDivElement>("offline-banner").hidden = !signedIn || !offline;
}

function renderAll(): void {
  renderHeader();
  renderPlayForm();
  renderPlayers();
  renderGuildList();
  renderHistory();
  renderDiagnostics();
  renderNotice();
  renderAuthVisibility();
  tickProgress();
}

function currentGuild(): GuildView | undefined {
  return state.guilds.find((guild) => guild.id === state.selectedGuildId);
}

function updateGuildSelect(): void {
  const select = byId<HTMLSelectElement>("guild-select");
  const signature = `${state.guilds.map((guild) => `${guild.id}:${guild.name}`).join("|")}#${state.selectedGuildId ?? ""}`;
  if (select.dataset.signature === signature) return;
  select.replaceChildren();
  if (state.guilds.length === 0) {
    const option = element("option", undefined, t("PANEL_NO_GUILDS"));
    option.value = "";
    option.disabled = true;
    option.selected = true;
    select.append(option);
  } else {
    const placeholder = element("option", undefined, t("PANEL_GUILD_PLACEHOLDER"));
    placeholder.value = "";
    placeholder.disabled = true;
    select.append(placeholder);
    for (const guild of state.guilds) {
      const option = element("option", undefined, guild.name);
      option.value = guild.id;
      select.append(option);
    }
    select.value = state.selectedGuildId ?? "";
  }
  select.disabled = state.guilds.length === 0;
  select.dataset.signature = signature;
}

function channelReason(channel: ChannelView, player: PlayerView | undefined): string | undefined {
  const current = player?.voiceChannelId ?? null;
  if (player && current !== null && channel.id !== current) return t("PANEL_VOICE_BOT_ELSEWHERE");
  if (player && current === channel.id) return undefined;
  if (channel.joinable) return undefined;
  return t(channel.full ? "PANEL_VOICE_FULL" : "PANEL_VOICE_NO_PERMISSION");
}

function resolveChannelSelection(guildId: string, player: PlayerView | undefined, channels: ChannelView[]): string {
  const enabled = (channel: ChannelView): boolean => channelReason(channel, player) === undefined;
  const saved = state.selectedChannels.get(guildId);
  const savedChannel = channels.find((channel) => channel.id === saved);
  if (saved && savedChannel && enabled(savedChannel)) return saved;
  const current = player?.voiceChannelId ? channels.find((channel) => channel.id === player.voiceChannelId) : undefined;
  if (current && enabled(current)) {
    state.selectedChannels.set(guildId, current.id);
    return current.id;
  }
  const first = channels.find(enabled);
  if (first) {
    state.selectedChannels.set(guildId, first.id);
    return first.id;
  }
  return "";
}

function channelOptionLabel(channel: ChannelView, reason: string | undefined, player: PlayerView | undefined): string {
  const parts = [channel.name, `(${t("PANEL_VOICE_LISTENERS", channel.listeners)})`];
  if (player && player.voiceChannelId === channel.id) parts.push(`(${t("PANEL_VOICE_BOT_HERE")})`);
  if (reason) parts.push(`— ${reason}`);
  return parts.join(" ");
}

function channelsSignature(guild: GuildView | undefined, player: PlayerView | undefined, loading: boolean): string {
  const base = [guild?.id ?? "", loading ? "1" : "0", player?.voiceChannelId ?? ""];
  const items = state.channels.map((channel) => `${channel.id}:${channel.name}:${channel.listeners}:${channel.full ? 1 : 0}:${channel.joinable ? 1 : 0}`);
  return [...base, items.join(";")].join("#");
}

interface ChannelContext {
  guild: GuildView | undefined;
  player: PlayerView | undefined;
  loading: boolean;
  channels: ChannelView[];
}

function channelContext(): ChannelContext {
  const guild = currentGuild();
  const player = guild ? state.players.get(guild.id) : undefined;
  const loading = guild !== undefined && (state.channelsLoading || state.channelsGuildId !== guild.id);
  return { guild, player, loading, channels: loading ? [] : state.channels };
}

function updateChannelSelect(): void {
  const select = byId<HTMLSelectElement>("channel-select");
  const hint = byId<HTMLSpanElement>("channel-hint");
  const context = channelContext();
  const signature = channelsSignature(context.guild, context.player, context.loading);
  if (select.dataset.signature !== signature) {
    rebuildChannelOptions(select, context);
    select.dataset.signature = signature;
  }
  updateChannelHint(hint, context);
}

function rebuildChannelOptions(select: HTMLSelectElement, context: ChannelContext): void {
  const { guild, player, loading, channels } = context;
  select.replaceChildren();
  const placeholder = element("option", undefined, t(loading ? "PANEL_VOICE_LOADING" : channels.length === 0 ? "PANEL_VOICE_NONE" : "PANEL_VOICE_PLACEHOLDER"));
  placeholder.value = "";
  placeholder.disabled = true;
  placeholder.selected = true;
  select.append(placeholder);
  let anyEnabled = false;
  for (const channel of channels) {
    const reason = channelReason(channel, player);
    if (!reason) anyEnabled = true;
    const option = element("option", undefined, channelOptionLabel(channel, reason, player));
    option.value = channel.id;
    option.disabled = reason !== undefined;
    select.append(option);
  }
  const selected = guild && channels.length > 0 ? resolveChannelSelection(guild.id, player, channels) : "";
  select.value = selected;
  select.disabled = !guild || loading || channels.length === 0 || !anyEnabled;
}

function updateChannelHint(hint: HTMLSpanElement, context: ChannelContext): void {
  const { guild, player, loading, channels } = context;
  if (!guild) {
    hint.textContent = "";
  } else if (loading) {
    hint.textContent = t("PANEL_VOICE_LOADING");
  } else if (channels.length === 0 || !channels.some((channel) => channelReason(channel, player) === undefined)) {
    hint.textContent = t(player?.voiceChannelId ? "PANEL_VOICE_BOT_ELSEWHERE" : "PANEL_VOICE_NONE");
  } else {
    hint.textContent = t("PANEL_PLAY_JOIN_HINT");
  }
}

function renderPlayForm(): void {
  updateGuildSelect();
  updateChannelSelect();
}

function authorText(author: string | null): string {
  return author && author.trim().length > 0 ? author : t("PANEL_UNKNOWN_ARTIST");
}

function buildTrackTitle(track: { title: string; uri: string | null }, className: string, focusKey?: string): HTMLElement {
  const label = track.title.length > 0 ? track.title : t("PANEL_UNKNOWN_TITLE");
  const url = safeUrl(track.uri, false);
  if (!url) return element("span", className, label);
  const link = element("a", className, label);
  link.href = url;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  if (focusKey) link.dataset.focusKey = focusKey;
  return link;
}

function buildArtwork(track: TrackView | null): HTMLElement {
  const url = safeUrl(track?.artworkUrl, true);
  if (url) {
    const image = element("img", "player-artwork");
    image.src = url;
    image.alt = "";
    image.loading = "lazy";
    image.referrerPolicy = "no-referrer";
    return image;
  }
  const placeholder = element("div", "player-artwork-placeholder", "♫");
  placeholder.setAttribute("aria-hidden", "true");
  return placeholder;
}

function buildChips(player: PlayerView, track: TrackView | null): HTMLDivElement {
  const chips = element("div", "chips");
  if (track?.source) chips.append(element("span", "chip", track.source));
  if (track?.isStream) chips.append(element("span", "chip chip-live", t("PANEL_LIVE")));
  if (player.paused) chips.append(element("span", "chip chip-paused", t("PANEL_PAUSED")));
  chips.append(element("span", "chip", t("PANEL_QUEUE_COUNT", player.queueLength)));
  return chips;
}

function buildProgress(player: PlayerView, track: TrackView | null): HTMLElement | null {
  if (!track || track.isStream || track.durationMs <= 0) return null;
  const row = element("div", "progress-row");
  const progress = element("progress", "progress-bar");
  const position = Math.min(track.durationMs, Math.max(0, player.positionMs));
  progress.max = track.durationMs;
  progress.value = position;
  progress.setAttribute("aria-label", t("PANEL_PROGRESS_LABEL"));
  const timeText = `${formatDuration(position)} / ${formatDuration(track.durationMs)}`;
  progress.setAttribute("aria-valuetext", timeText);
  const time = element("span", "progress-time", timeText);
  row.append(progress, time);
  return row;
}

function buildPlayerHeader(guild: GuildView, player: PlayerView): HTMLElement {
  const header = element("div", "player-header");
  const track = player.track;
  const main = element("div", "player-main");
  const heading = element("h3", "player-guild", guild.name);
  heading.id = `player-title-${guild.id}`;
  main.append(heading);
  if (track) {
    main.append(buildTrackTitle(track, "track-title", `player:${guild.id}:track`), element("span", "track-author", authorText(track.author)), buildChips(player, track));
    const progress = buildProgress(player, track);
    if (progress) main.append(progress);
  } else {
    main.append(element("span", "track-title", t("PANEL_NOTHING_LOADED")), buildChips(player, null));
  }
  header.append(buildArtwork(track), main);
  return header;
}

function nextLoopMode(mode: LoopMode): LoopMode {
  if (mode === "off") return "track";
  return mode === "track" ? "queue" : "off";
}

function buildControls(guild: GuildView, player: PlayerView): HTMLElement {
  const wrap = element("div", "controls");
  const id = guild.id;
  const run = (action: string, body?: Record<string, unknown>): (() => void) => () => {
    void performAction(id, action, body);
  };
  const loopLabel = t("PANEL_LOOP_LABEL", t(LOOP_LABEL_KEYS[player.loop]));
  const autoplay = actionButton(t(player.autoplay ? "PANEL_BUTTON_AUTOPLAY_ON" : "PANEL_BUTTON_AUTOPLAY_OFF"), `player:${id}:autoplay`, run("autoplay", { enabled: !player.autoplay }));
  autoplay.setAttribute("aria-pressed", String(player.autoplay));
  const stop = actionButton(t("PANEL_BUTTON_STOP"), `player:${id}:stop`, () => {
    confirmStopGuild = confirmStopGuild === id ? null : id;
    renderPlayers();
  }, "btn btn-danger");
  wrap.append(
    actionButton(t("PANEL_BUTTON_BACK"), `player:${id}:back`, run("back")),
    actionButton(t(player.paused ? "PANEL_BUTTON_RESUME" : "PANEL_BUTTON_PAUSE"), `player:${id}:pause`, run(player.paused ? "resume" : "pause")),
    actionButton(t("PANEL_BUTTON_SKIP"), `player:${id}:skip`, run("skip")),
    actionButton(t("PANEL_BUTTON_SHUFFLE"), `player:${id}:shuffle`, run("shuffle")),
    actionButton(loopLabel, `player:${id}:loop`, run("loop", { mode: nextLoopMode(player.loop) })),
    autoplay,
    actionButton(t("PANEL_BUTTON_CLEAR"), `player:${id}:clear`, run("clear")),
    stop,
    actionButton(t("PANEL_BUTTON_ADD"), `player:${id}:add`, () => focusPlayFor(id)),
  );
  return wrap;
}

function queueVolume(guildId: string, level: number): void {
  const clamped = clampVolume(level);
  volumeDrafts.set(guildId, clamped);
  const existing = volumeTimers.get(guildId);
  if (existing !== undefined) window.clearTimeout(existing);
  const timer = window.setTimeout(() => {
    volumeTimers.delete(guildId);
    const draft = volumeDrafts.get(guildId);
    if (draft === undefined) return;
    volumeDrafts.delete(guildId);
    void performAction(guildId, "volume", { level: draft });
  }, VOLUME_DEBOUNCE_MS);
  volumeTimers.set(guildId, timer);
}

function buildVolumeControl(guild: GuildView, player: PlayerView): HTMLElement {
  const row = element("div", "volume-row");
  const inputId = `volume-${guild.id}`;
  const label = element("label", undefined, t("PANEL_VOLUME_LABEL"));
  label.htmlFor = inputId;
  const input = element("input");
  input.type = "range";
  input.min = "0";
  input.max = "100";
  input.step = "1";
  input.id = inputId;
  input.dataset.focusKey = `player:${guild.id}:volume`;
  input.setAttribute("aria-label", t("PANEL_VOLUME_LABEL"));
  const value = volumeDrafts.get(guild.id) ?? player.volume;
  input.value = String(value);
  const output = element("output", "volume-value", t("PANEL_VOLUME_VALUE", value));
  output.htmlFor = inputId;
  input.addEventListener("input", () => {
    const level = Number(input.value);
    output.textContent = t("PANEL_VOLUME_VALUE", level);
    queueVolume(guild.id, level);
  });
  input.addEventListener("change", () => queueVolume(guild.id, Number(input.value)));
  row.append(label, input, output);
  return row;
}

function buildConfirmBox(guild: GuildView): HTMLElement | null {
  if (confirmStopGuild !== guild.id) return null;
  const box = element("div", "confirm-box");
  box.setAttribute("role", "group");
  const confirm = actionButton(t("PANEL_CONFIRM_STOP"), `player:${guild.id}:stop-confirm`, () => {
    confirmStopGuild = null;
    renderPlayers();
    void performAction(guild.id, "stop");
  }, "btn btn-danger");
  const cancel = actionButton(t("PANEL_CONFIRM_CANCEL"), `player:${guild.id}:stop-cancel`, () => {
    confirmStopGuild = null;
    renderPlayers();
  });
  box.append(element("p", undefined, t("PANEL_STOP_CONFIRM", guild.name)), confirm, cancel);
  return box;
}

function buildQueueItem(guildId: string, track: TrackView, index: number): HTMLLIElement {
  const item = element("li", "queue-item");
  const meta = element("div", "queue-meta");
  meta.append(buildTrackTitle(track, "queue-title", `queue:${guildId}:${index}:title`), element("span", "queue-author", authorText(track.author)));
  const duration = element("span", "queue-duration", track.isStream ? t("PANEL_LIVE") : formatDuration(track.durationMs));
  const jump = actionButton(t("PANEL_BUTTON_JUMP"), `queue:${guildId}:${index}`, () => {
    void performAction(guildId, "jump", { index });
  });
  jump.setAttribute("aria-label", t("PANEL_JUMP_LABEL", index + 1));
  item.append(element("span", "queue-index", t("PANEL_QUEUE_INDEX", index + 1)), meta, duration, jump);
  return item;
}

function buildQueue(guildId: string, tracks: TrackView[]): HTMLElement {
  const block = element("div", "queue-block");
  block.append(element("h4", undefined, t("PANEL_QUEUE_TITLE", tracks.length)));
  if (tracks.length === 0) {
    block.append(element("p", "empty", t("PANEL_QUEUE_EMPTY")));
    return block;
  }
  const list = element("ol", "queue-list");
  tracks.forEach((track, index) => list.append(buildQueueItem(guildId, track, index)));
  block.append(list);
  return block;
}

function buildPlayerCard(guild: GuildView, player: PlayerView, queue: TrackView[]): HTMLElement {
  const card = element("article", "player-card");
  card.dataset.guildId = guild.id;
  card.setAttribute("aria-labelledby", `player-title-${guild.id}`);
  card.append(buildPlayerHeader(guild, player), buildControls(guild, player), buildVolumeControl(guild, player));
  const confirm = buildConfirmBox(guild);
  if (confirm) card.append(confirm);
  card.append(buildQueue(guild.id, queue));
  return card;
}

function patchPlayerCard(card: HTMLElement, fresh: HTMLElement): void {
  // Same position on both cards, so the elapsed time alone never counts as a change.
  const now = Date.now();
  updateCardProgress(card, now);
  updateCardProgress(fresh, now);
  const scrollTop = card.querySelector(".queue-list")?.scrollTop ?? 0;
  const volume = card.querySelector(".volume-row");
  const volumeInUse = volume?.contains(document.activeElement) === true;
  swapChildren(card, [...fresh.children].map((section) => (volume && volumeInUse && section.className === volume.className ? volume : section)));
  const list = card.querySelector(".queue-list");
  if (list && list.scrollTop !== scrollTop) list.scrollTop = scrollTop;
}

function playerCard(container: HTMLElement, guild: GuildView, player: PlayerView): HTMLElement {
  const fresh = buildPlayerCard(guild, player, state.queues.get(guild.id) ?? []);
  const card = [...container.querySelectorAll<HTMLElement>(".player-card")].find((node) => node.dataset.guildId === guild.id);
  if (!card) return fresh;
  patchPlayerCard(card, fresh);
  return card;
}

function focusAfterRemoval(container: HTMLElement, guildId: string): void {
  restoreFocus(container, `player:${guildId}:stop`);
  if (container.contains(document.activeElement)) return;
  const heading = byId<HTMLElement>("players-title");
  heading.tabIndex = -1;
  heading.focus({ preventScroll: true });
}

function renderPlayers(): void {
  const container = byId<HTMLDivElement>("players-list");
  const active = document.activeElement;
  const focusedGuild = active && container.contains(active) ? active.closest<HTMLElement>(".player-card")?.dataset.guildId : undefined;
  const nodes: Node[] = [];
  for (const guild of state.guilds) {
    const player = state.players.get(guild.id);
    if (player) nodes.push(playerCard(container, guild, player));
  }
  if (nodes.length === 0) nodes.push(element("p", "empty", t("PANEL_NO_PLAYERS")));
  swapChildren(container, nodes);
  if (focusedGuild && !container.contains(document.activeElement)) focusAfterRemoval(container, focusedGuild);
}

function progressSnapshot(guildId: string, now: number): { position: number; duration: number } | null {
  const player = state.players.get(guildId);
  const track = player?.track;
  if (!player || !track || track.isStream || track.durationMs <= 0) return null;
  const fetchedAt = playerFetchedAt.get(guildId) ?? now;
  const elapsed = player.playing && !player.paused ? Math.max(0, now - fetchedAt) : 0;
  return {
    position: Math.min(track.durationMs, Math.max(0, player.positionMs + elapsed)),
    duration: track.durationMs,
  };
}

function updateCardProgress(card: HTMLElement, now: number): void {
  const guildId = card.dataset.guildId;
  if (!guildId) return;
  const snapshot = progressSnapshot(guildId, now);
  if (!snapshot) return;
  const progress = card.querySelector<HTMLProgressElement>(".progress-bar");
  const time = card.querySelector<HTMLElement>(".progress-time");
  if (!progress || !time) return;
  progress.value = snapshot.position;
  time.textContent = `${formatDuration(snapshot.position)} / ${formatDuration(snapshot.duration)}`;
  progress.setAttribute("aria-valuetext", time.textContent);
}

function tickProgress(): void {
  const now = Date.now();
  for (const card of document.querySelectorAll<HTMLElement>(".player-card")) updateCardProgress(card, now);
}

function buildGuildIcon(guild: GuildView): HTMLElement {
  const url = safeUrl(guild.iconUrl, true);
  if (url) {
    const image = element("img", "guild-icon");
    image.src = url;
    image.alt = "";
    image.loading = "lazy";
    image.referrerPolicy = "no-referrer";
    return image;
  }
  const initial = guild.name.trim().charAt(0).toUpperCase() || "♪";
  return element("div", "guild-icon", initial);
}

function buildGuildItem(guild: GuildView): HTMLLIElement {
  const selected = guild.id === state.selectedGuildId;
  const item = element("li", selected ? "guild-item selected" : "guild-item");
  const info = element("div", "guild-info");
  info.append(element("strong", "guild-name", guild.name));
  const badge = element("span", guild.playing ? "chip guild-badge playing" : "chip guild-badge", t(guild.playing ? "PANEL_GUILD_PLAYING" : "PANEL_GUILD_IDLE"));
  info.append(badge);
  const button = actionButton(t("PANEL_GUILD_SELECT"), `guild:${guild.id}:select`, () => selectGuild(guild.id), selected ? "btn btn-primary" : "btn");
  button.setAttribute("aria-pressed", String(selected));
  item.append(buildGuildIcon(guild), info, button);
  return item;
}

function renderGuildList(): void {
  const list = byId<HTMLUListElement>("guild-list");
  if (state.guilds.length === 0) {
    swapChildren(list, [element("li", "empty", t("PANEL_NO_GUILDS"))]);
    return;
  }
  swapChildren(list, state.guilds.map((guild) => buildGuildItem(guild)));
}

function buildHistoryItem(entry: HistoryEntry, index: number): HTMLLIElement {
  const item = element("li", "history-item");
  const main = element("div", "history-main");
  main.append(buildTrackTitle(entry, "queue-title", `history:${index}:title`), element("span", "track-author", authorText(entry.author)));
  const meta = element("div", "history-meta");
  meta.append(element("span", undefined, t("PANEL_PLAYED_AT", formatDateTime(entry.playedAt))));
  if (entry.source) meta.append(element("span", "chip", entry.source));
  if (entry.autoplay) meta.append(element("span", "chip", t("PANEL_HISTORY_AUTOPLAY")));
  item.append(main, meta);
  return item;
}

function renderHistory(): void {
  const list = byId<HTMLOListElement>("history-list");
  const context = byId<HTMLParagraphElement>("history-context");
  const guild = currentGuild();
  context.textContent = guild ? t("PANEL_HISTORY_FOR", guild.name) : "";
  if (!guild || state.historyGuildId !== guild.id || state.history.length === 0) {
    swapChildren(list, [element("li", "empty", t("PANEL_HISTORY_EMPTY"))]);
    return;
  }
  swapChildren(list, state.history.map((entry, index) => buildHistoryItem(entry, index)));
}

function diagRow(label: string, value: string): HTMLLIElement {
  const row = element("li", "diag-row");
  row.append(element("span", "diag-label", label), element("span", "diag-value", value));
  return row;
}

function diagLine(text: string): HTMLLIElement {
  return element("li", "diag-line", text);
}

function diagCard(title: string, rows: Node[]): HTMLElement {
  const card = element("div", "diag-card");
  const list = element("ul", "diag-list");
  list.append(...rows);
  card.append(element("h3", undefined, title), list);
  return card;
}

function buildBotDiag(status: StatusView): HTMLElement {
  return diagCard(t("PANEL_DIAG_BOT"), [
    diagRow(t("PANEL_STAT_UPTIME"), formatUptime(status.uptimeMs)),
    diagRow(t("PANEL_STAT_PING"), formatPing(status.pingMs)),
    diagLine(t("PANEL_DIAG_BUN", status.bunVersion)),
    diagLine(t("PANEL_DIAG_MEMORY", formatMegabytes(status.rssBytes), formatMegabytes(status.heapUsedBytes))),
    diagLine(t("PANEL_DIAG_LOOP_LAG", Math.round(status.loopLagMs))),
  ]);
}

function pluginDiagRows(plugins: PluginMismatch[] | null): Node[] {
  if (plugins === null) return [diagLine(t("PANEL_DIAG_PLUGINS_PUBLIC"))];
  if (plugins.length === 0) return [diagLine(t("PANEL_DIAG_PLUGINS_OK"))];
  return plugins.map((plugin) =>
    diagLine(t("PANEL_DIAG_PLUGIN_DRIFT", plugin.name, plugin.actual ?? t("PANEL_DIAG_PLUGIN_MISSING"), plugin.expected)),
  );
}

function statsDiagRows(stats: LavalinkStats | "pending" | null): Node[] {
  if (stats === "pending") return [diagLine(t("PANEL_DIAG_STATS_PENDING"))];
  if (!stats) return [];
  return [diagLine(t("PANEL_DIAG_STATS", stats.players, stats.playingPlayers, formatUptime(stats.uptimeMs)))];
}

function buildLavalinkDiag(lavalink: LavalinkView): HTMLElement {
  const mode = t(lavalink.mode === "local" ? "PANEL_DIAG_MODE_LOCAL" : "PANEL_DIAG_MODE_PUBLIC");
  const rows: Node[] = [
    diagLine(t("PANEL_DIAG_MODE", mode)),
    diagLine(t("PANEL_DIAG_NODE", lavalink.address ?? t("PANEL_DIAG_NODE_HIDDEN"))),
    diagLine(t("PANEL_DIAG_CONNECTED", t(lavalink.connected ? "PANEL_DIAG_YES" : "PANEL_DIAG_NO"))),
    diagLine(t("PANEL_DIAG_VERSION", lavalink.version ?? t("PANEL_DIAG_UNKNOWN"))),
    ...statsDiagRows(lavalink.stats),
  ];
  return diagCard(t("PANEL_DIAG_LAVALINK"), rows);
}

function buildPotDiag(pot: PotStatus | undefined): HTMLElement | null {
  if (!pot) return null;
  const rows: Node[] = [
    diagLine(pot.lastSuccessAt === null ? t("PANEL_DIAG_POTOKEN_NEVER") : t("PANEL_DIAG_POTOKEN_LAST", formatDateTime(pot.lastSuccessAt))),
  ];
  if (pot.lastError) rows.push(diagLine(t("PANEL_DIAG_POTOKEN_ERROR", formatDateTime(pot.lastError.at), pot.lastError.message)));
  return diagCard(t("PANEL_DIAG_POTOKEN"), rows);
}

function renderDiagnostics(): void {
  const container = byId<HTMLDivElement>("diagnostics");
  const status = state.status;
  if (!status) {
    swapChildren(container, [element("p", "empty", t("PANEL_DIAG_UNAVAILABLE"))]);
    return;
  }
  const nodes: Node[] = [
    buildBotDiag(status),
    buildLavalinkDiag(status.lavalink),
    diagCard(t("PANEL_DIAG_PLUGINS"), pluginDiagRows(status.lavalink.plugins)),
  ];
  const pot = buildPotDiag(status.poToken);
  if (pot) nodes.push(pot);
  swapChildren(container, nodes);
}

function defaultErrorCode(status: number): string {
  if (status === 401) return "UNAUTHORIZED";
  if (status === 429) return "LOCKED_OUT";
  if (status === 404) return "NOT_FOUND";
  return "INTERNAL";
}

function errorKeyFor(code: string | undefined): string {
  return code ? ERROR_KEYS[code] ?? "PANEL_ERROR_OTHER" : "PANEL_ERROR_OTHER";
}

async function readResponseBody(response: Response): Promise<unknown> {
  try {
    const body: unknown = await response.json();
    return body;
  } catch {
    return null;
  }
}

function requestHeaders(activeToken: string, hasBody: boolean): Record<string, string> {
  const headers: Record<string, string> = { Authorization: `Bearer ${activeToken}` };
  if (hasBody) headers["Content-Type"] = "application/json";
  return headers;
}

function parseRetryAfter(header: string | null): number | undefined {
  if (header === null) return undefined;
  const parsed = Number(header);
  return Number.isFinite(parsed) ? Math.max(0, Math.ceil(parsed)) : undefined;
}

function errorResult(response: Response, data: unknown): FetchResult {
  const error = isRecord(data) && isRecord(data.error) ? data.error : {};
  return {
    ok: false,
    status: response.status,
    code: typeof error.code === "string" ? error.code : defaultErrorCode(response.status),
    message: typeof error.message === "string" ? error.message : undefined,
    retryAfter: parseRetryAfter(response.headers.get("retry-after")),
  };
}

async function apiRequest(path: string, options: RequestOptions = {}): Promise<FetchResult> {
  const activeToken = options.token ?? token;
  if (!activeToken) return { ok: false, status: 401, code: "UNAUTHORIZED" };
  const bodyText = options.body === undefined ? undefined : JSON.stringify(options.body);
  const headers = requestHeaders(activeToken, bodyText !== undefined);
  let response: Response;
  try {
    response = await fetch(path, { method: options.method ?? "GET", headers, body: bodyText, cache: "no-store" });
  } catch {
    return { ok: false, status: 0, code: "UNREACHABLE" };
  }
  const data = await readResponseBody(response);
  if (response.ok) return { ok: true, status: response.status, data };
  return errorResult(response, data);
}

function firstFailure(results: readonly FetchResult[]): FetchResult | null {
  for (const result of results) {
    if (!result.ok && result.status !== 404) return result;
  }
  return null;
}

function malformedResult(): FetchResult {
  return { ok: false, status: 0, code: "UNREACHABLE" };
}

function isCurrent(guard: RefreshGuard): boolean {
  return guard.seq === refreshSeq && guard.epoch === sessionEpoch && token !== null && !stopped;
}

function pickSelectedGuild(guilds: GuildView[]): string | null {
  if (guilds.length === 0) return null;
  if (state.selectedGuildId && guilds.some((guild) => guild.id === state.selectedGuildId)) return state.selectedGuildId;
  const playing = guilds.find((guild) => guild.playing || guild.voiceChannelId !== null);
  return (playing ?? guilds[0])?.id ?? null;
}

async function loadBase(guard: RefreshGuard): Promise<StageOutcome<{ guilds: GuildView[]; status: StatusView }>> {
  const results = await Promise.all([apiRequest("/api/v1/guilds"), apiRequest("/api/v1/status")]);
  if (!isCurrent(guard)) return { kind: "stale" };
  const failure = firstFailure(results);
  if (failure) return { kind: "fail", result: failure };
  const guilds = parseGuilds(results[0]?.data);
  const status = parseStatus(results[1]?.data);
  if (!guilds || !status) return { kind: "fail", result: malformedResult() };
  return { kind: "ok", value: { guilds, status } };
}

async function loadPlayers(guilds: GuildView[], guard: RefreshGuard): Promise<StageOutcome<Map<string, PlayerView>>> {
  const results = await Promise.all(guilds.map((guild) => apiRequest(`/api/v1/guilds/${encodeURIComponent(guild.id)}/player`)));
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
  const results = await Promise.all(targets.map((guild) => apiRequest(`/api/v1/guilds/${encodeURIComponent(guild.id)}/queue`)));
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
  const results = await Promise.all([apiRequest(`${base}/channels`), apiRequest(`${base}/history`)]);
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
  const selectedGuildId = pickSelectedGuild(base.value.guilds);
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

function applyRefresh(data: PanelData): void {
  const now = Date.now();
  const selectedChanged = state.selectedGuildId !== data.selectedGuildId;
  state.guilds = data.guilds;
  state.status = data.status;
  state.players = data.players;
  state.queues = data.queues;
  state.channels = data.channels;
  state.channelsGuildId = data.selectedGuildId;
  state.channelsLoading = false;
  state.history = data.history;
  state.historyGuildId = data.selectedGuildId;
  state.selectedGuildId = data.selectedGuildId;
  state.lastUpdated = now;
  if (selectedChanged) confirmStopGuild = null;
  if (confirmStopGuild !== null && !data.players.has(confirmStopGuild)) confirmStopGuild = null;
  playerFetchedAt.clear();
  for (const guildId of data.players.keys()) playerFetchedAt.set(guildId, now);
  offline = false;
  renderAll();
}

// A 5xx with one of the API's own codes (such as LAVALINK_ERROR) comes from a bot that is answering.
function isOfflineResult(result: FetchResult): boolean {
  if (result.status === 0) return true;
  return result.status >= 500 && !Object.hasOwn(ERROR_KEYS, result.code ?? "");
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
  const guard: RefreshGuard = { seq: ++refreshSeq, epoch: sessionEpoch };
  const outcome = await loadPanelData(guard);
  if (!isCurrent(guard)) return;
  if (outcome.kind === "fail") {
    handleRefreshFailure(outcome.result);
    return;
  }
  if (outcome.kind === "ok") applyRefresh(outcome.value);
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
}

function stopPolling(): void {
  if (pollTimer !== undefined) {
    window.clearInterval(pollTimer);
    pollTimer = undefined;
  }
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
  const result = await apiRequest(path, { method: "POST", body });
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

function resetState(): void {
  state.guilds = [];
  state.status = null;
  state.players = new Map();
  state.queues = new Map();
  state.channels = [];
  state.channelsGuildId = null;
  state.channelsLoading = false;
  state.history = [];
  state.historyGuildId = null;
  state.selectedGuildId = null;
  state.selectedChannels = new Map();
  state.lastUpdated = null;
  playerFetchedAt.clear();
  volumeDrafts.clear();
  for (const timer of volumeTimers.values()) window.clearTimeout(timer);
  volumeTimers.clear();
  confirmStopGuild = null;
}

function endSession(nextNotice: Notice | null): void {
  sessionEpoch++;
  refreshSeq++;
  stopped = true;
  token = null;
  clearStoredToken();
  stopPolling();
  resetState();
  offline = false;
  notice = nextNotice;
  renderAll();
  const input = byId<HTMLInputElement>("token-input");
  input.value = "";
  input.focus({ preventScroll: true });
}

function selectGuild(guildId: string): void {
  if (!guildId || state.selectedGuildId === guildId) return;
  state.selectedGuildId = guildId;
  state.channels = [];
  state.channelsGuildId = null;
  state.channelsLoading = true;
  state.history = [];
  state.historyGuildId = null;
  renderAll();
  if (token && !stopped) void refresh();
}

function focusPlayFor(guildId: string): void {
  if (state.selectedGuildId !== guildId) selectGuild(guildId);
  byId<HTMLElement>("play-card").scrollIntoView({ block: "start" });
  byId<HTMLInputElement>("query-input").focus({ preventScroll: false });
}

function handleChannelChange(event: Event): void {
  const target = event.currentTarget;
  if (!(target instanceof HTMLSelectElement)) return;
  const guildId = state.selectedGuildId;
  if (guildId && target.value) state.selectedChannels.set(guildId, target.value);
}

function handlePlaySubmit(event: Event): void {
  event.preventDefault();
  if (playInFlight) return;
  const guildId = byId<HTMLSelectElement>("guild-select").value;
  const channelId = byId<HTMLSelectElement>("channel-select").value;
  const queryInput = byId<HTMLInputElement>("query-input");
  const query = queryInput.value.trim();
  const next = byId<HTMLInputElement>("next-input").checked;
  if (!guildId || !query || (!channelId && !state.players.has(guildId))) {
    setNotice("error", noticeKey("PANEL_PLAY_REQUIRED"));
    return;
  }
  playInFlight = true;
  setNotice("info", noticeKey("PANEL_WORKING"));
  const body: Record<string, unknown> = channelId ? { query, next, channelId } : { query, next };
  void runAction(`/api/v1/guilds/${encodeURIComponent(guildId)}/play`, body).then((result) => {
    if (result?.ok) queryInput.value = "";
  }).finally(() => {
    playInFlight = false;
  });
}

async function signIn(candidate: string, remember: boolean): Promise<void> {
  const result = await apiRequest("/api/v1/guilds", { token: candidate });
  if (result.ok) {
    saveToken(candidate, remember);
    sessionEpoch++;
    stopped = false;
    offline = false;
    notice = null;
    resetState();
    byId<HTMLInputElement>("token-input").value = "";
    startPolling();
    renderAll();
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
  byId<HTMLSelectElement>("guild-select").dataset.signature = "";
  byId<HTMLSelectElement>("channel-select").dataset.signature = "";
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

function bindStaticEvents(): void {
  byId<HTMLFormElement>("sign-in-form").addEventListener("submit", handleSignIn);
  byId<HTMLFormElement>("play-form").addEventListener("submit", handlePlaySubmit);
  byId<HTMLSelectElement>("guild-select").addEventListener("change", (event) => {
    const target = event.currentTarget;
    if (target instanceof HTMLSelectElement) selectGuild(target.value);
  });
  byId<HTMLSelectElement>("channel-select").addEventListener("change", handleChannelChange);
  byId<HTMLSelectElement>("language-select").addEventListener("change", handleLanguageChange);
  byId<HTMLSelectElement>("theme-select").addEventListener("change", handleThemeChange);
  byId<HTMLButtonElement>("refresh-btn").addEventListener("click", manualRefresh);
  byId<HTMLButtonElement>("sign-out-btn").addEventListener("click", () => {
    endSession({ tone: "info", text: noticeKey("PANEL_SIGNED_OUT") });
  });
  document.addEventListener("visibilitychange", onVisibilityChange);
  window.setInterval(tickProgress, 1000);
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
  bindStaticEvents();
  applyStaticI18n();
  renderAll();
  if (token) {
    startPolling();
    void refresh();
  }
}

bootstrap();
