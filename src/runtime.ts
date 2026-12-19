// Process-level helpers for the bootstrap in index.ts.
import type { LavalinkManager } from "lavalink-client";
import { logger } from "./logger.ts";

type LavalinkPacket = Parameters<LavalinkManager["sendRawData"]>[0];

const LAVALINK_PACKETS: ReadonlySet<unknown> = new Set(["VOICE_STATE_UPDATE", "VOICE_SERVER_UPDATE", "CHANNEL_DELETE"]);

// Raw gateway packets lavalink-client needs: voice updates and channel deletes. It reads the fields itself.
export function isLavalinkPacket(packet: unknown): packet is LavalinkPacket {
  if (typeof packet !== "object" || packet === null || !("t" in packet) || !("d" in packet)) return false;
  return LAVALINK_PACKETS.has(packet.t) && typeof packet.d === "object" && packet.d !== null;
}

// Failed work counts as finished: shutdown only cares that it is over.
export async function finishWithin(work: Promise<void>, deadlineMs: number): Promise<"complete" | "timeout"> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), deadlineMs);
  });
  const finished = work.then(
    () => "complete" as const,
    () => "complete" as const,
  );
  const result = await Promise.race([finished, deadline]);
  clearTimeout(timer);
  return result;
}

const HEARTBEAT_INTERVAL_MS = 30_000;

// The container healthcheck reads the file's age.
export function startHeartbeat(path: string): ReturnType<typeof setInterval> {
  const beat = (): void => {
    Bun.write(path, String(Date.now())).catch((error: unknown) => {
      logger.debug("Failed to write healthcheck heartbeat:", error instanceof Error ? error.message : error);
    });
  };
  beat();
  return setInterval(beat, HEARTBEAT_INTERVAL_MS);
}

// One log line for a fatal error: its message and code, without the stack or source excerpt.
export function errorSummary(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const code = "code" in error && (typeof error.code === "string" || typeof error.code === "number") ? ` (${error.code})` : "";
  return `${error.message}${code}`;
}

// Event-loop delay as timer drift, for setInterval callbacks: perf_hooks' monitorEventLoopDelay reads 0 under Bun.
export function driftMeter(intervalMs: number, now: () => number = () => performance.now()): () => number {
  let last = now();
  return () => {
    const at = now();
    const drift = Math.max(0, at - last - intervalMs);
    last = at;
    return drift;
  };
}
