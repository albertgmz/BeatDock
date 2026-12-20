import { describe, expect, test } from "bun:test";
import { redact } from "./logger.ts";

const LOGGER_PATH = `${import.meta.dir}/logger.ts`;

// LOG_LEVEL is read once at import time, so each level runs in its own process.
async function runLogger(logLevel: string): Promise<{ stdout: string; stderr: string }> {
  const script = `
    import { logger } from ${JSON.stringify(LOGGER_PATH)};
    logger.debug("debug-msg");
    logger.info("info-msg", { a: 1 });
    logger.cmd("cmd-msg");
    logger.track("track-msg");
    logger.warn("warn-msg");
    logger.error("error-msg");
  `;
  const proc = Bun.spawn([process.execPath, "-e", script], {
    env: { ...Bun.env, LOG_LEVEL: logLevel, NO_COLOR: "1" },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr] = await Promise.all([proc.stdout.text(), proc.stderr.text()]);
  await proc.exited;
  return { stdout, stderr };
}

describe("logger", () => {
  test("defaults to info: hides debug, prints info/cmd/track to stdout and warn/error to stderr", async () => {
    const { stdout, stderr } = await runLogger("");
    expect(stdout).not.toContain("debug-msg");
    expect(stdout).toMatch(/^\d\d:\d\d:\d\d \[INFO\] {2}info-msg \{/m);
    expect(stdout).toContain("[CMD]   cmd-msg");
    expect(stdout).toContain("[TRACK] track-msg");
    expect(stderr).toContain("[WARN]  warn-msg");
    expect(stderr).toContain("[ERROR] error-msg");
  });

  test("LOG_LEVEL is case-insensitive and warn hides info, cmd and track", async () => {
    const { stdout, stderr } = await runLogger("WARN");
    expect(stdout).toBe("");
    expect(stderr).toContain("warn-msg");
    expect(stderr).toContain("error-msg");
  });

  test("LOG_LEVEL=debug prints debug", async () => {
    const { stdout } = await runLogger("debug");
    expect(stdout).toContain("[DEBUG] debug-msg");
  });

  test("an unknown LOG_LEVEL falls back to info", async () => {
    const { stdout } = await runLogger("verbose");
    expect(stdout).not.toContain("debug-msg");
    expect(stdout).toContain("info-msg");
  });
});

describe("redact", () => {
  test("replaces every occurrence of every secret", () => {
    expect(redact("token=abc pass=xyz again abc", ["abc", "xyz"])).toBe(
      "token=[redacted] pass=[redacted] again [redacted]",
    );
  });

  test("ignores empty secrets", () => {
    expect(redact("hello", ["", "nope"])).toBe("hello");
  });
});
