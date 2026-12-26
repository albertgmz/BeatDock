// The state of the bot, Lavalink, its plugins and the poToken, shown in the settings.
import type { LavalinkStats, LavalinkView, PluginMismatch, PotStatus, StatusView } from "./data.js";
import type { Format } from "./dom.js";
import { element, type Translate } from "./shared.js";

function formatUptime(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const parts = [days > 0 ? `${days}d` : "", hours > 0 ? `${hours}h` : "", minutes > 0 ? `${minutes}m` : ""];
  return [...parts.filter(Boolean), `${total % 60}s`].join(" ");
}

export function formatPing(pingMs: number, t: Translate): string {
  return pingMs < 0 ? t("PANEL_PING_UNKNOWN") : t("PANEL_PING_MS", Math.round(pingMs));
}

function formatMegabytes(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function diagRow(label: string, value: string): HTMLLIElement {
  const row = element("li", "diag-row");
  row.append(element("span", "diag-label", label), element("span", "diag-value", value));
  return row;
}

// "Mode: own server" becomes a row; a sentence stays one line.
function diagFact(text: string): HTMLLIElement {
  const [label, value, ...rest] = text.split(": ");
  return label && value && rest.length === 0 ? diagRow(label, value) : diagLine(text);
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

function buildBotDiag(status: StatusView, t: Translate): HTMLElement {
  return diagCard(t("PANEL_DIAG_BOT"), [
    diagRow(t("PANEL_STAT_UPTIME"), formatUptime(status.uptimeMs)),
    diagRow(t("PANEL_STAT_PING"), formatPing(status.pingMs, t)),
    diagLine(t("PANEL_DIAG_BUN", status.bunVersion)),
    diagFact(t("PANEL_DIAG_MEMORY", formatMegabytes(status.rssBytes), formatMegabytes(status.heapUsedBytes))),
    diagFact(t("PANEL_DIAG_LOOP_LAG", Math.round(status.loopLagMs))),
  ]);
}

function pluginDiagRows(plugins: PluginMismatch[] | null, t: Translate): Node[] {
  if (plugins === null) return [diagLine(t("PANEL_DIAG_PLUGINS_PUBLIC"))];
  if (plugins.length === 0) return [diagLine(t("PANEL_DIAG_PLUGINS_OK"))];
  return plugins.map((plugin) =>
    diagLine(t("PANEL_DIAG_PLUGIN_DRIFT", plugin.name, plugin.actual ?? t("PANEL_DIAG_PLUGIN_MISSING"), plugin.expected)),
  );
}

function statsDiagRows(stats: LavalinkStats | "pending" | null, t: Translate): Node[] {
  if (stats === "pending") return [diagLine(t("PANEL_DIAG_STATS_PENDING"))];
  if (!stats) return [];
  return [diagLine(t("PANEL_DIAG_STATS", stats.players, stats.playingPlayers, formatUptime(stats.uptimeMs)))];
}

function buildLavalinkDiag(lavalink: LavalinkView, t: Translate): HTMLElement {
  const mode = t(lavalink.mode === "local" ? "PANEL_DIAG_MODE_LOCAL" : "PANEL_DIAG_MODE_PUBLIC");
  const rows: Node[] = [
    diagFact(t("PANEL_DIAG_MODE", mode)),
    diagFact(t("PANEL_DIAG_NODE", lavalink.address ?? t("PANEL_DIAG_NODE_HIDDEN"))),
    diagFact(t("PANEL_DIAG_CONNECTED", t(lavalink.connected ? "PANEL_DIAG_YES" : "PANEL_DIAG_NO"))),
    diagFact(t("PANEL_DIAG_VERSION", lavalink.version ?? t("PANEL_DIAG_UNKNOWN"))),
    ...statsDiagRows(lavalink.stats, t),
  ];
  return diagCard(t("PANEL_DIAG_LAVALINK"), rows);
}

function buildPotDiag(pot: PotStatus | undefined, { t, formatDate }: Format): HTMLElement | null {
  if (!pot) return null;
  const rows: Node[] = [
    diagFact(pot.lastSuccessAt === null ? t("PANEL_DIAG_POTOKEN_NEVER") : t("PANEL_DIAG_POTOKEN_LAST", formatDate(pot.lastSuccessAt))),
  ];
  if (pot.lastError) rows.push(diagLine(t("PANEL_DIAG_POTOKEN_ERROR", formatDate(pot.lastError.at), pot.lastError.message)));
  return diagCard(t("PANEL_DIAG_POTOKEN"), rows);
}

export function buildDiagnostics(status: StatusView | null, format: Format): Node[] {
  const { t } = format;
  if (!status) return [element("p", "empty", t("PANEL_DIAG_UNAVAILABLE"))];
  const pot = buildPotDiag(status.poToken, format);
  return [
    buildBotDiag(status, t),
    buildLavalinkDiag(status.lavalink, t),
    diagCard(t("PANEL_DIAG_PLUGINS"), pluginDiagRows(status.lavalink.plugins, t)),
    ...(pot ? [pot] : []),
  ];
}
