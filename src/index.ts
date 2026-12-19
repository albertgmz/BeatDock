import { Client, GatewayIntentBits } from "discord.js";
import { type Config, ConfigError, loadConfig } from "./config.ts";
import { type BotContext, createBotContext } from "./discord/context.ts";
import { PlayerMessages } from "./discord/playerMessage.ts";
import { updatePresence } from "./discord/presence.ts";
import { translator } from "./discord/text.ts";
import { registerEvents } from "./events/index.ts";
import { createLavalink } from "./lavalink/manager.ts";
import { type PotRefresher, startPotRefresher } from "./lavalink/potRefresher.ts";
import { logger } from "./logger.ts";
import { autoplayFunction, registerPlayerEvents } from "./player/events.ts";
import { FailureTracker } from "./player/failures.ts";
import { PlayerLifecycle } from "./player/lifecycle.ts";
import { PlayerState } from "./player/state.ts";
import { errorSummary, finishWithin, isLavalinkPacket, startHeartbeat } from "./runtime.ts";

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

async function createContext(config: Config): Promise<BotContext> {
  const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates] });
  const state = new PlayerState(config.autoplayDefault);
  const lavalink = await createLavalink(config, {
    sendToShard: (guildId, payload) => client.guilds.cache.get(guildId)?.shard.send(payload),
    playerOptions: {
      clientBasedPositionUpdateInterval: 1000,
      defaultSearchPlatform: config.defaultSearchPlatform,
      onEmptyQueue: { destroyAfterMs: config.queueEmptyDestroyMs, autoPlayFunction: autoplayFunction(state, config) },
    },
  });
  const playerMessages = new PlayerMessages({
    client,
    manager: lavalink.manager,
    state,
    t: translator(config.defaultLanguage),
  });
  const lifecycle = new PlayerLifecycle((guildId) => playerMessages.update(guildId));
  return createBotContext({ client, config, lavalink, state, lifecycle, failures: new FailureTracker(), playerMessages });
}

function wirePlayback(ctx: BotContext): void {
  const { client, lavalink, playerMessages } = ctx;
  registerPlayerEvents(lavalink.manager, {
    state: ctx.state,
    lifecycle: ctx.lifecycle,
    failures: ctx.failures,
    notify: (guildId, key, args = []) => playerMessages.sendToPlayerChannel(guildId, ctx.t(key, ...args)),
    updatePresence: (activeCount) => updatePresence(client.user, ctx.t, activeCount),
    cleanupGuild: (guildId) => void playerMessages.delete(guildId),
  });
  // lavalink-client needs the raw voice packets to connect audio.
  client.on("raw", (packet: unknown) => {
    if (isLavalinkPacket(packet)) void lavalink.manager.sendRawData(packet);
  });
}

interface Heartbeat {
  timer?: ReturnType<typeof setInterval>;
}

function handleShutdown(ctx: BotContext, heartbeat: Heartbeat, potRefresher: PotRefresher): void {
  const shutdown = async (signal: string): Promise<void> => {
    logger.info(`Received ${signal}, shutting down gracefully...`);
    clearInterval(heartbeat.timer);
    potRefresher.stop();
    ctx.lifecycle.clearAll();
    const work = (async () => {
      await ctx.lavalink.stop();
      await ctx.client.destroy();
    })();
    if ((await finishWithin(work, SHUTDOWN_TIMEOUT_MS)) === "timeout") {
      logger.warn(`Graceful shutdown exceeded ${SHUTDOWN_TIMEOUT_MS}ms deadline; exiting`);
    }
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

async function bootstrap(): Promise<void> {
  const config = readConfig();
  const ctx = await createContext(config);
  // Local Lavalink only; a no-op for public nodes.
  const potRefresher = startPotRefresher(ctx.lavalink.manager, config);
  wirePlayback(ctx);
  registerEvents(ctx.client, ctx);
  const heartbeat: Heartbeat = {};
  handleShutdown(ctx, heartbeat, potRefresher);
  await ctx.client.login(config.token);
  heartbeat.timer = startHeartbeat(config.healthcheckHeartbeatPath);
}

process.on("unhandledRejection", (error) => {
  logger.error("Unhandled promise rejection:", error);
});

bootstrap().catch((error: unknown) => {
  logger.error(`Failed to start bot: ${errorSummary(error)}`);
  logger.debug("Startup error:", error);
  process.exit(1);
});
