import pc from "picocolors";

export const LOG_LEVELS = ["debug", "info", "warn", "error"] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];
type Tag = LogLevel | "cmd" | "track";

const THRESHOLD: Record<Tag, number> = { debug: 0, info: 1, warn: 2, error: 3, cmd: 1, track: 1 };

const TAGS: Record<Tag, string> = {
  debug: pc.dim("[DEBUG]"),
  info: pc.cyan("[INFO] "),
  cmd: pc.magenta("[CMD]  "),
  track: pc.blue("[TRACK]"),
  warn: pc.yellow("[WARN] "),
  error: pc.red("[ERROR]"),
};

export function isLogLevel(value: string): value is LogLevel {
  return (LOG_LEVELS as readonly string[]).includes(value);
}

const configured = Bun.env.LOG_LEVEL?.toLowerCase() ?? "";
const currentThreshold = THRESHOLD[isLogLevel(configured) ? configured : "info"];

function timestamp(): string {
  const now = new Date();
  return [now.getHours(), now.getMinutes(), now.getSeconds()].map((n) => String(n).padStart(2, "0")).join(":");
}

function writerFor(tag: Tag): (...args: unknown[]) => void {
  if (tag === "error") return console.error;
  if (tag === "warn") return console.warn;
  return console.log;
}

function log(tag: Tag, args: unknown[]): void {
  if (THRESHOLD[tag] < currentThreshold) return;
  writerFor(tag)(`${pc.dim(timestamp())} ${TAGS[tag]}`, ...args);
}

export const logger = {
  debug: (...args: unknown[]): void => log("debug", args),
  info: (...args: unknown[]): void => log("info", args),
  warn: (...args: unknown[]): void => log("warn", args),
  error: (...args: unknown[]): void => log("error", args),
  cmd: (...args: unknown[]): void => log("cmd", args),
  track: (...args: unknown[]): void => log("track", args),
};

export function redact(text: string, secrets: readonly string[]): string {
  return secrets.reduce((result, secret) => (secret ? result.replaceAll(secret, "[redacted]") : result), text);
}
