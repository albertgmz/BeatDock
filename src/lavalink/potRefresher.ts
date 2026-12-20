import type { LavalinkManager } from "lavalink-client";
import type { Config } from "../config.ts";
import { logger, redact } from "../logger.ts";
import { errorSummary } from "../runtime.ts";

const HTTP_TIMEOUT_MS = 30_000;
const DEFAULT_FIRST_RETRY_MS = 30_000;

interface PoToken {
  poToken: string;
  visitorData: string;
  expiresAt: number;
}

export interface PotStatus {
  lastSuccessAt: number | null;
  // Already redacted.
  lastError: { at: number; message: string } | null;
}

export interface PotRefresher {
  stop(): void;
  // Undefined when the refresher is off (public Lavalink).
  status(): PotStatus | undefined;
}

export interface PotRefresherTiming {
  // First backoff after a failure; it doubles up to the refresh interval.
  firstRetryMs?: number;
}

const isFilled = (value: unknown): value is string => typeof value === "string" && value !== "";

// bgutil answers { poToken, contentBinding, expiresAt }; the content binding is the visitorData youtube-source wants.
function parsePoToken(body: unknown): PoToken {
  if (typeof body !== "object" || body === null) throw new Error("bgutil answered without a JSON object");
  const { poToken, contentBinding, expiresAt } = body as Record<string, unknown>;
  const expires = typeof expiresAt === "string" ? Date.parse(expiresAt) : Number.NaN;
  if (!isFilled(poToken) || !isFilled(contentBinding) || Number.isNaN(expires)) {
    throw new Error("bgutil answered without poToken, contentBinding and expiresAt");
  }
  return { poToken, visitorData: contentBinding, expiresAt: expires };
}

async function mint(bgutilUrl: string): Promise<PoToken> {
  // bgutil 2.x rejects form bodies (415), an Origin header (403) and the old visitor_data field (400).
  const response = await fetch(`${bgutilUrl}/get_pot`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
    signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`bgutil answered HTTP ${response.status}`);
  return parsePoToken(await response.json());
}

type LavalinkTarget = { host: string; port: number; password: string };

interface LoopOptions {
  bgutilUrl: string;
  intervalMs: number;
  firstRetryMs: number;
}

async function push(lavalink: LavalinkTarget, token: PoToken): Promise<void> {
  const response = await fetch(`http://${lavalink.host}:${lavalink.port}/youtube`, {
    method: "POST",
    headers: { Authorization: lavalink.password, "Content-Type": "application/json" },
    body: JSON.stringify({ poToken: token.poToken, visitorData: token.visitorData }),
    signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`Lavalink answered HTTP ${response.status}`);
}

// Keeps youtube-source's WEB clients supplied with a poToken: mint on connect and every interval, and
// hand the last good one straight back after a reconnect, since a restarted Lavalink forgets it.
export function startPotRefresher(
  manager: LavalinkManager,
  config: Pick<Config, "lavalink" | "potRefresh">,
  timing: PotRefresherTiming = {},
): PotRefresher {
  const { lavalink, potRefresh } = config;
  if (lavalink.mode !== "local" || !potRefresh) return { stop: () => undefined, status: () => undefined };
  const loop = createRefreshLoop(lavalink, { ...potRefresh, firstRetryMs: timing.firstRetryMs ?? DEFAULT_FIRST_RETRY_MS });
  manager.nodeManager.on("connect", loop.onConnect);
  return {
    stop: () => {
      loop.stop();
      manager.nodeManager.off("connect", loop.onConnect);
    },
    status: () => loop.status(),
  };
}

function createRefreshLoop(lavalink: LavalinkTarget, options: LoopOptions): PotRefresher & { onConnect: () => void } {
  const { bgutilUrl, intervalMs, firstRetryMs } = options;
  let lastGood: PoToken | undefined;
  let retryMs = firstRetryMs;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const status: PotStatus = { lastSuccessAt: null, lastError: null };

  const schedule = (delayMs: number): void => {
    clearTimeout(timer);
    if (!stopped) timer = setTimeout(() => void refresh(), delayMs);
  };

  const retryLater = (what: string, error: unknown, minted?: PoToken): void => {
    const secrets = [lavalink.password, lastGood?.poToken ?? "", minted?.poToken ?? ""];
    const detail = redact(errorSummary(error), secrets);
    status.lastError = { at: Date.now(), message: `${what} failed: ${detail}` };
    logger.warn(`YouTube poToken ${what} failed, retrying in ${retryMs / 1000}s: ${detail}`);
    schedule(retryMs);
    retryMs = Math.min(retryMs * 2, intervalMs);
  };

  const refresh = async (): Promise<void> => {
    let minted: PoToken | undefined;
    try {
      minted = await mint(bgutilUrl);
      await push(lavalink, minted);
      lastGood = minted;
      status.lastSuccessAt = Date.now();
      retryMs = firstRetryMs;
      logger.debug("Pushed a fresh YouTube poToken to Lavalink");
      schedule(intervalMs);
    } catch (error) {
      retryLater(minted ? "push" : "mint", error, minted);
    }
  };

  const repush = async (token: PoToken): Promise<void> => {
    try {
      await push(lavalink, token);
      status.lastSuccessAt = Date.now();
      logger.debug("Pushed the last YouTube poToken to the reconnected Lavalink");
    } catch (error) {
      retryLater("push", error);
    }
  };

  const onConnect = (): void => {
    if (lastGood && lastGood.expiresAt > Date.now()) {
      void repush(lastGood);
      return;
    }
    clearTimeout(timer);
    void refresh();
  };

  return {
    onConnect,
    stop: () => {
      stopped = true;
      clearTimeout(timer);
    },
    status: () => ({ ...status }),
  };
}
