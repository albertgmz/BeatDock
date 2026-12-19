// /status: administrator-only diagnostics. Nothing it renders may carry a secret.
import { EmbedBuilder, InteractionContextType, MessageFlags, PermissionFlagsBits, SlashCommandBuilder } from "discord.js";
import type { LavalinkNode } from "lavalink-client";
import type { Config } from "../config.ts";
import type { BotContext } from "../discord/context.ts";
import { requireAdmin } from "../discord/guards.ts";
import { type Translate, truncateText } from "../discord/text.ts";
import { findPluginMismatches, type PluginMismatch } from "../lavalink/pluginCheck.ts";
import type { PotStatus } from "../lavalink/potRefresher.ts";
import { redact } from "../logger.ts";
import { formatUptime } from "./about.ts";
import type { Command } from "./index.ts";

const COLOR = 0x0099ff;
const LAG_PROBE_MS = 50;
const ERROR_LENGTH = 300;
// Whole-text redaction of a shorter secret (a public node's "1" or "free") would mangle numbers and words.
const MIN_SECRET_LENGTH = 8;
// The userinfo part of any URL: `scheme://user:password@`.
const URL_CREDENTIALS = /\b([a-z][a-z\d+.-]*:\/\/)[^\s/@]+@/gi;

export interface NodeStatsView {
  players: number;
  playingPlayers: number;
  uptimeMs: number;
  memoryUsedBytes: number;
  memoryAllocatedBytes: number;
  // Fractions of one, as Lavalink reports them.
  lavalinkLoad: number;
  systemLoad: number;
}

export interface LavalinkStatus {
  mode: Config["lavalink"]["mode"];
  // host:port of our own node, the host of an allowlisted public node, otherwise hidden.
  address: string | null;
  connected: boolean;
  version: string | null;
  // Pending until Lavalink's first stats message; null when not connected.
  stats: NodeStatsView | "pending" | null;
  // Null when not checked: public nodes run their own plugins.
  plugins: PluginMismatch[] | null;
}

export interface StatusSnapshot {
  uptimeMs: number;
  bunVersion: string;
  rssBytes: number;
  heapUsedBytes: number;
  // -1 until the first heartbeat is acknowledged.
  pingMs: number;
  guilds: number;
  activePlayers: number;
  loopLagMs: number;
  lavalink: LavalinkStatus;
  // Undefined when the refresher is off.
  poToken: PotStatus | undefined;
}

// How late a timer fires past its delay: the time the event loop was too busy to run it.
export function measureLoopLag(delayMs = LAG_PROBE_MS): Promise<number> {
  const started = performance.now();
  return new Promise((resolve) => {
    setTimeout(() => resolve(Math.max(0, performance.now() - started - delayMs)), delayMs);
  });
}

export function scrub(text: string, secrets: readonly string[]): string {
  return redact(text, secrets).replace(URL_CREDENTIALS, "$1[redacted]@");
}

export function statusSecrets(config: Pick<Config, "token" | "lavalink">, node: LavalinkNode | undefined): string[] {
  const password = config.lavalink.mode === "local" ? config.lavalink.password : "";
  return [config.token, password, node?.options.authorization ?? ""].filter((secret) => secret.length >= MIN_SECRET_LENGTH);
}

function nodeAddress(config: Pick<Config, "lavalink" | "publicNodeHostAllowlist">, node: LavalinkNode | undefined): string | null {
  const { lavalink } = config;
  if (lavalink.mode === "local") return `${lavalink.host}:${lavalink.port}`;
  return node && config.publicNodeHostAllowlist.length > 0 ? node.options.host : null;
}

// lavalink-client zero-fills node.stats until the first stats message; a running Lavalink never reports uptime 0.
function nodeStats({ stats }: LavalinkNode): NodeStatsView | "pending" {
  if (stats.uptime === 0) return "pending";
  return {
    players: stats.players,
    playingPlayers: stats.playingPlayers,
    uptimeMs: stats.uptime,
    memoryUsedBytes: stats.memory.used,
    memoryAllocatedBytes: stats.memory.allocated,
    lavalinkLoad: stats.cpu.lavalinkLoad,
    systemLoad: stats.cpu.systemLoad,
  };
}

export function collectLavalink(config: Pick<Config, "lavalink" | "publicNodeHostAllowlist">, node: LavalinkNode | undefined): LavalinkStatus {
  const connected = node?.connected === true;
  const info = node?.info ?? null;
  return {
    mode: config.lavalink.mode,
    address: nodeAddress(config, node),
    connected,
    version: info?.version.semver ?? null,
    stats: node && connected ? nodeStats(node) : null,
    plugins: config.lavalink.mode === "local" && info ? findPluginMismatches(info.plugins) : null,
  };
}

const megabytes = (bytes: number): string => `${(bytes / 1024 / 1024).toFixed(1)} MB`;
const percent = (load: number): string => `${(load * 100).toFixed(1)}%`;

function botField(snapshot: StatusSnapshot, t: Translate): string {
  const ping = snapshot.pingMs < 0 ? t("STATUS_UNKNOWN") : `${Math.round(snapshot.pingMs)} ms`;
  return t(
    "STATUS_BOT_DETAILS",
    formatUptime(snapshot.uptimeMs),
    snapshot.bunVersion,
    megabytes(snapshot.rssBytes),
    megabytes(snapshot.heapUsedBytes),
    ping,
    snapshot.guilds,
    snapshot.activePlayers,
    `${Math.round(snapshot.loopLagMs)} ms`,
  );
}

function lavalinkField(status: LavalinkStatus, t: Translate, clean: (text: string) => string): string {
  const mode = t(status.mode === "local" ? "STATUS_MODE_LOCAL" : "STATUS_MODE_PUBLIC");
  const address = status.address === null ? t("STATUS_PUBLIC_NODE") : clean(status.address);
  const node = t("STATUS_LAVALINK_NODE", mode, address, t(status.connected ? "STATUS_YES" : "STATUS_NO"));
  const { stats } = status;
  if (!stats) return node;
  const version = status.version === null ? t("STATUS_UNKNOWN") : clean(status.version);
  if (stats === "pending") return `${node}\n${t("STATUS_LAVALINK_STATS_PENDING", version)}`;
  const details = t(
    "STATUS_LAVALINK_STATS",
    version,
    stats.players,
    stats.playingPlayers,
    formatUptime(stats.uptimeMs),
    megabytes(stats.memoryUsedBytes),
    megabytes(stats.memoryAllocatedBytes),
    percent(stats.lavalinkLoad),
    percent(stats.systemLoad),
  );
  return `${node}\n${details}`;
}

function pluginsField(plugins: PluginMismatch[], t: Translate, clean: (text: string) => string): string {
  if (plugins.length === 0) return t("STATUS_PLUGINS_OK");
  return plugins
    .map(({ name, expected, actual }) => t("STATUS_PLUGIN_DRIFT", clean(name), actual === null ? t("STATUS_PLUGIN_MISSING") : clean(actual), clean(expected)))
    .join("\n");
}

const unixSeconds = (ms: number): number => Math.floor(ms / 1000);

function poTokenField({ lastSuccessAt, lastError }: PotStatus, t: Translate, clean: (text: string) => string): string {
  const success = lastSuccessAt === null ? t("STATUS_POTOKEN_NEVER") : t("STATUS_POTOKEN_LAST_OK", unixSeconds(lastSuccessAt));
  if (!lastError) return success;
  return `${success}\n${t("STATUS_POTOKEN_ERROR", unixSeconds(lastError.at), truncateText(clean(lastError.message), ERROR_LENGTH))}`;
}

// Text from outside (errors, versions) is scrubbed before escaping, which could split a secret, and every field again after.
export function buildStatusEmbed(snapshot: StatusSnapshot, t: Translate, secrets: readonly string[]): EmbedBuilder {
  const clean = (text: string): string => scrub(text, secrets);
  const fields = [
    { name: t("STATUS_BOT"), value: botField(snapshot, t) },
    { name: t("STATUS_LAVALINK"), value: lavalinkField(snapshot.lavalink, t, clean) },
  ];
  if (snapshot.lavalink.plugins) fields.push({ name: t("STATUS_PLUGINS"), value: pluginsField(snapshot.lavalink.plugins, t, clean) });
  if (snapshot.poToken) fields.push({ name: t("STATUS_POTOKEN"), value: poTokenField(snapshot.poToken, t, clean) });
  return new EmbedBuilder()
    .setColor(COLOR)
    .setTitle(t("STATUS_TITLE"))
    .addFields(fields.map((field) => ({ name: clean(field.name), value: clean(field.value) })))
    .setTimestamp();
}

type StatusSource = {
  potRefresher: Pick<BotContext["potRefresher"], "status">;
  config: Pick<Config, "lavalink" | "publicNodeHostAllowlist">;
  state: Pick<BotContext["state"], "activeCount">;
  lavalink: Pick<BotContext["lavalink"], "manager">;
  client: { uptime: number | null; ws: { ping: number }; guilds: { cache: { size: number } } };
};

export async function collectStatus(ctx: StatusSource): Promise<StatusSnapshot> {
  const loopLagMs = await measureLoopLag();
  const { client } = ctx;
  const node = [...ctx.lavalink.manager.nodeManager.nodes.values()][0];
  const memory = process.memoryUsage();
  return {
    uptimeMs: client.uptime ?? 0,
    bunVersion: Bun.version,
    rssBytes: memory.rss,
    heapUsedBytes: memory.heapUsed,
    pingMs: client.ws.ping,
    guilds: client.guilds.cache.size,
    activePlayers: ctx.state.activeCount,
    loopLagMs,
    lavalink: collectLavalink(ctx.config, node),
    poToken: ctx.potRefresher.status(),
  };
}

export const statusCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("status")
    .setDescription("Shows bot and Lavalink diagnostics (administrators only).")
    .setContexts(InteractionContextType.Guild)
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),
  async execute(interaction, ctx) {
    if (!(await requireAdmin(interaction, ctx.t))) return;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const snapshot = await collectStatus({ ...ctx, client: interaction.client });
    const node = [...ctx.lavalink.manager.nodeManager.nodes.values()][0];
    await interaction.editReply({ embeds: [buildStatusEmbed(snapshot, ctx.t, statusSecrets(ctx.config, node))] });
  },
};
