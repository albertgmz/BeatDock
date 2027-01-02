import type { Database } from "bun:sqlite";
import { Client, GatewayIntentBits } from "discord.js";
import { type ApiServer, startApi } from "./api/server.ts";
import { resetVotesOnStart } from "./commands/voteSkip.ts";
import { type Config, ConfigError, loadConfig } from "./config.ts";
import { openDatabase } from "./db.ts";
import { rejoinAfterErrorDestroy } from "./discord/alwaysOn.ts";
import { type BotContext, createBotContext } from "./discord/context.ts";
import { PlayerMessages } from "./discord/playerMessage.ts";
import { updatePresence } from "./discord/presence.ts";
import { translator } from "./discord/text.ts";
import { cleanUpVoiceStatus, showVoiceStatus, VoiceStatus } from "./discord/voiceStatus.ts";
import { registerEvents } from "./events/index.ts";
import { isAlone } from "./events/voiceStateUpdate.ts";
import { openHistoryStore, playedEntry } from "./history/store.ts";
import { createLavalink } from "./lavalink/manager.ts";
import { isConfigOutdated } from "./lavalink/pluginCheck.ts";
import { startPotRefresher } from "./lavalink/potRefresher.ts";
import { logger } from "./logger.ts";
import { autoplayFunction, registerPlayerEvents } from "./player/events.ts";
import { FailureTracker } from "./player/failures.ts";
import { holdTracks } from "./player/hold.ts";
import { PlayerLifecycle } from "./player/lifecycle.ts";
import { PlayerState } from "./player/state.ts";
import { startWatchdog } from "./player/watchdog.ts";
import { errorSummary, finishWithin, isLavalinkPacket, startHeartbeat } from "./runtime.ts";
import { openGuildSettings } from "./settings/store.ts";
import { openVoiceStatuses } from "./settings/voiceStatuses.ts";

const SHUTDOWN_TIMEOUT_MS = 5000;

function readConfig(): Config {
  try {
    return loadConfig(Bun.env);
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    console.error(error.message);
    process.exit(1);
  }
}

async function createContext(config: Config, db: Database): Promise<BotContext> {
  const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates] });
  const state = new PlayerState(config.autoplayDefault);
  const settings = openGuildSettings(db);
  const lavalink = await createLavalink(config, {
    sendToShard: (guildId, payload) => client.guilds.cache.get(guildId)?.shard.send(payload),
    keepIdlePlayer: (guildId) => settings.get(guildId).alwaysOn,
    playerOptions: {
      clientBasedPositionUpdateInterval: 1000,
      defaultSearchPlatform: config.defaultSearchPlatform,
      // No destroyAfterMs: it would apply to every guild, 24/7 ones included; player/events.ts schedules the idle destroy.
      onEmptyQueue: { autoPlayFunction: autoplayFunction(state, config) },
    },
  });
  const playerMessages = new PlayerMessages({
    client,
    manager: lavalink.manager,
    state,
    t: translator(config.defaultLanguage),
  });
  const lifecycle = new PlayerLifecycle((guildId) => playerMessages.update(guildId));
  const history = openHistoryStore(db);
  // Local Lavalink only; a no-op for public nodes.
  const potRefresher = startPotRefresher(lavalink.manager, config);
  return createBotContext({ client, config, lavalink, state, lifecycle, failures: new FailureTracker(), playerMessages, history, settings, potRefresher });
}

function wirePlayback(ctx: BotContext, db: Database): void {
  const { client, lavalink, playerMessages } = ctx;
  registerPlayerEvents(lavalink.manager, {
    state: ctx.state,
    lifecycle: ctx.lifecycle,
    failures: ctx.failures,
    notify: (guildId, key, args = []) => playerMessages.sendToPlayerChannel(guildId, ctx.t(key, ...args)),
    updatePresence: (activeCount) => updatePresence(client.user, ctx.t, activeCount),
    cleanupGuild: (guildId) => void playerMessages.delete(guildId),
    recordPlayed: (guildId, track) => ctx.history.record(playedEntry(guildId, track)),
    isAlwaysOn: (guildId) => ctx.settings.get(guildId).alwaysOn,
    isConfigOutdated: (player) => isConfigOutdated(ctx.config.lavalink.mode, player.node.info),
    idleDestroyMs: ctx.config.queueEmptyDestroyMs,
  });
  const voiceStatus = new VoiceStatus(client.rest, openVoiceStatuses(db));
  cleanUpVoiceStatus(client, voiceStatus);
  if (ctx.config.voiceChannelStatus) showVoiceStatus(lavalink.manager, voiceStatus);
  rejoinAfterErrorDestroy(ctx);
  resetVotesOnStart(lavalink.manager);
  // lavalink-client needs the raw voice packets to connect audio.
  client.on("raw", (packet: unknown) => {
    if (isLavalinkPacket(packet)) void lavalink.manager.sendRawData(packet);
  });
}

// Filled in once login succeeds; the shutdown handlers are in place before that.
interface Running {
  timer?: ReturnType<typeof setInterval>;
  api?: ApiServer | null;
}

function handleShutdown(ctx: BotContext, db: Database, running: Running, stopWatchdog: () => void): void {
  const shutdown = async (signal: string): Promise<void> => {
    logger.info(`Received ${signal}, shutting down gracefully...`);
    clearInterval(running.timer);
    ctx.potRefresher.stop();
    stopWatchdog();
    ctx.lifecycle.clearAll();
    const work = (async () => {
      await running.api?.stop();
      await ctx.lavalink.stop();
      await ctx.client.destroy();
    })();
    if ((await finishWithin(work, SHUTDOWN_TIMEOUT_MS)) === "timeout") {
      logger.warn(`Graceful shutdown exceeded ${SHUTDOWN_TIMEOUT_MS}ms deadline; exiting`);
    }
    db.close();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

async function bootstrap(): Promise<void> {
  const config = readConfig();
  const db = openDatabase(config.databasePath);
  const ctx = await createContext(config, db);
  wirePlayback(ctx, db);
  holdTracks(ctx.lavalink.manager);
  const stopWatchdog = startWatchdog(ctx.lavalink.manager, {
    notify: (guildId, key) => ctx.playerMessages.sendToPlayerChannel(guildId, ctx.t(key)),
    isAlone: (guildId) => isAlone(ctx.client.guilds.cache.get(guildId)?.members.me?.voice.channel, ctx.client.user?.id),
  });
  registerEvents(ctx.client, ctx);
  const running: Running = {};
  handleShutdown(ctx, db, running, stopWatchdog);
  await ctx.client.login(config.token);
  running.api = config.api ? startApi(ctx, config.api) : null;
  running.timer = startHeartbeat(config.healthcheckHeartbeatPath);
}

process.on("unhandledRejection", (error) => {
  logger.error("Unhandled promise rejection:", error);
});

bootstrap().catch((error: unknown) => {
  logger.error(`Failed to start bot: ${errorSummary(error)}`);
  logger.debug("Startup error:", error);
  process.exit(1);
});
