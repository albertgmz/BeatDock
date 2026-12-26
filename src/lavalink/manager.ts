import {
  type BotClientOptions,
  DestroyReasons,
  type LavalinkNode,
  type LavalinkNodeOptions,
  LavalinkManager,
  type ManagerOptions,
  type ManagerPlayerOptions,
} from "lavalink-client";
import type { Config } from "../config.ts";
import { logger } from "../logger.ts";
import { verifyNodePlugins } from "./pluginCheck.ts";
import { type PublicNode, PublicNodeProvider } from "./publicNodes.ts";
import { type RecoveryDeps, recoverPlayersAfterRestart } from "./recovery.ts";
import { skipSponsors } from "./sponsorBlock.ts";

const NODE_ID = "main-node";
const DEFAULT_RETRY_DELAY_MS = 5000;
const PUBLIC_RETRY_AMOUNT = 3;
const CRITICAL_TIMEOUT_MS = 5 * 60 * 1000;
const DEFAULT_STOP_TIMEOUT_MS = 3000;

type NodeSource = Pick<PublicNodeProvider, "next" | "destroy">;

export interface LavalinkDeps {
  sendToShard: ManagerOptions["sendToShard"];
  playerOptions?: ManagerPlayerOptions;
  retryDelayMs?: number;
  // How long stop() waits for players to be destroyed on Lavalink.
  stopTimeoutMs?: number;
  // Defaults to the public node list; only read in public mode.
  publicNodes?: NodeSource;
  keepIdlePlayer?: RecoveryDeps["keepIdle"];
}

export interface Lavalink {
  manager: LavalinkManager;
  start(user: BotClientOptions): Promise<void>;
  stop(): Promise<void>;
  isAvailable(): boolean;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function describeNode(node: PublicNode): string {
  return `${node.secure ? "wss" : "ws"}://${node.host}:${node.port}`;
}

function publicOptions(node: PublicNode, retryDelay: number): LavalinkNodeOptions {
  const { host, port, password, secure } = node;
  return { id: NODE_ID, host, port, authorization: password, secure, retryAmount: PUBLIC_RETRY_AMOUNT, retryDelay };
}

// Shutdown leaves the nodes alone: destroying one can close a CONNECTING socket (unhandled ws error), and the process exits next anyway.
// Destroying a player leaves voice first, then tells Lavalink, which may hang on a frozen node.
async function destroyPlayers(manager: LavalinkManager, timeoutMs: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, timeoutMs);
  });
  const players = [...manager.players.values()];
  await Promise.race([Promise.allSettled(players.map((player) => player.destroy(DestroyReasons.Disconnected))), timeout]);
  clearTimeout(timer);
}

function describeClose({ code, reason }: { code?: number; reason?: string }): string {
  const closed = `code ${code ?? "unknown"}`;
  return reason ? `${closed}, reason: ${reason}` : closed;
}

function logConnection(manager: LavalinkManager, mode: Config["lavalink"]["mode"]): void {
  let up = false;
  let everConnected = false;
  manager.nodeManager.on("connect", (node) => {
    logger.info(everConnected ? "Lavalink reconnected" : "Lavalink node connected successfully");
    up = true;
    everConnected = true;
    // Every connect: the remedy recreates Lavalink, so the reconnect is when the operator needs it again.
    if (mode !== "local") return;
    verifyNodePlugins(node).catch((error: unknown) => logger.debug(`Lavalink plugin check failed: ${errorMessage(error)}`));
  });
  manager.nodeManager.on("disconnect", (_node, reason) => {
    if (!up) return;
    up = false;
    logger.warn(`Lavalink node disconnected (${describeClose(reason)})`);
  });
  manager.nodeManager.on("error", (_node, error) => logger.debug(`Lavalink node error: ${errorMessage(error)}`));
}

interface NodeSocket {
  readyState: number;
  on(event: "error", listener: () => void): unknown;
  terminate(): void;
}

function isNodeSocket(value: unknown): value is NodeSocket {
  if (typeof value !== "object" || value === null) return false;
  if (!("readyState" in value) || typeof value.readyState !== "number") return false;
  return "on" in value && typeof value.on === "function" && "terminate" in value && typeof value.terminate === "function";
}

// lavalink-client's heartbeat timeout forgets its socket without closing it, so Lavalink keeps the old session playing.
function terminateStaleSockets(manager: LavalinkManager): void {
  const sockets = new WeakMap<LavalinkNode, NodeSocket>();
  manager.nodeManager.on("connect", (node) => {
    const socket: unknown = Reflect.get(node, "socket");
    if (isNodeSocket(socket)) sockets.set(node, socket);
  });
  manager.nodeManager.on("disconnect", (node) => {
    const socket = sockets.get(node);
    sockets.delete(node);
    // Never a CONNECTING socket: terminating one throws an unhandled ws error.
    if (socket?.readyState !== WebSocket.OPEN && socket?.readyState !== WebSocket.CLOSING) return;
    socket.on("error", () => undefined);
    socket.terminate();
  });
}

function rotatePublicNodes(manager: LavalinkManager, source: NodeSource, retryDelay: number): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;

  const rotate = async (): Promise<void> => {
    try {
      const next = await source.next();
      if (stopped) return;
      if (!next) throw new Error("No public Lavalink nodes available");
      logger.info(`Rotating to public node: ${describeNode(next)}`);
      manager.nodeManager.createNode(publicOptions(next, retryDelay)).connect();
    } catch (error) {
      logger.warn(`Public node rotation failed: ${errorMessage(error)}`);
      timer = setTimeout(() => void rotate(), retryDelay);
    }
  };

  manager.nodeManager.on("destroy", (_node, reason) => {
    if (reason !== DestroyReasons.NodeReconnectFail || stopped) return;
    logger.warn("Public Lavalink node is unreachable, rotating to another one");
    void rotate();
  });
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

function startPublicProvider(allowlist: readonly string[]): NodeSource {
  logger.info("No local Lavalink configured, fetching public Lavalink servers...");
  const provider = new PublicNodeProvider(allowlist);
  provider.startAutoRefresh();
  return provider;
}

async function firstPublicNode(source: NodeSource, retryDelay: number): Promise<LavalinkNodeOptions> {
  const node = await source.next();
  if (!node) {
    source.destroy();
    throw new Error("Failed to fetch public Lavalink nodes. Cannot start without a Lavalink server.");
  }
  logger.warn("Using public Lavalink servers — search queries and track requests are sent to third-party servers");
  logger.info(`Selected public node: ${describeNode(node)}`);
  return publicOptions(node, retryDelay);
}

async function initialNode(
  config: Pick<Config, "lavalink" | "publicNodeHostAllowlist">,
  deps: LavalinkDeps,
  retryDelay: number,
): Promise<{ node: LavalinkNodeOptions; source?: NodeSource }> {
  const { lavalink } = config;
  if (lavalink.mode === "local") {
    logger.info("Using local Lavalink server");
    const { host, port, password } = lavalink;
    // Local mode leans on lavalink-client's own reconnect and never gives up, nor replaces the node.
    return { node: { id: NODE_ID, host, port, authorization: password, retryAmount: Number.POSITIVE_INFINITY, retryDelay } };
  }
  const source = deps.publicNodes ?? startPublicProvider(config.publicNodeHostAllowlist);
  return { node: await firstPublicNode(source, retryDelay), source };
}

function warnIfNeverConnected(manager: LavalinkManager): void {
  if ([...manager.nodeManager.nodes.values()].some((node) => node.connected)) return;
  logger.error(
    "CRITICAL: Lavalink has not connected after 5 minutes!\n" +
      "  - Check if Lavalink container is running: docker ps\n" +
      "  - Check Lavalink logs: docker logs <lavalink-container>\n" +
      "  - Verify network connectivity between containers",
  );
}

export async function createLavalink(
  config: Pick<Config, "lavalink" | "publicNodeHostAllowlist"> & Partial<Pick<Config, "sponsorBlock">>,
  deps: LavalinkDeps,
): Promise<Lavalink> {
  const retryDelay = deps.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
  const { node, source } = await initialNode(config, deps, retryDelay);
  const manager = new LavalinkManager({
    nodes: [node],
    sendToShard: deps.sendToShard,
    autoSkip: true,
    playerOptions: deps.playerOptions,
  });
  logConnection(manager, config.lavalink.mode);
  terminateStaleSockets(manager);
  const prepare = config.sponsorBlock ? skipSponsors : undefined;
  if (prepare) manager.on("playerCreate", (player) => void prepare(player));
  recoverPlayersAfterRestart(manager, { keepIdle: deps.keepIdlePlayer, prepare });
  const stopRotation = source ? rotatePublicNodes(manager, source, retryDelay) : undefined;
  let criticalTimer: ReturnType<typeof setTimeout> | undefined;

  return {
    manager,
    start: async (user) => {
      criticalTimer = setTimeout(() => warnIfNeverConnected(manager), CRITICAL_TIMEOUT_MS);
      await manager.init(user);
    },
    stop: async () => {
      clearTimeout(criticalTimer);
      stopRotation?.();
      source?.destroy();
      await destroyPlayers(manager, deps.stopTimeoutMs ?? DEFAULT_STOP_TIMEOUT_MS);
    },
    isAvailable: () => manager.nodeManager.nodes.get(NODE_ID)?.connected === true,
  };
}
