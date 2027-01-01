import type { LavalinkNode } from "lavalink-client";
import type { Config } from "../config.ts";
import { logger } from "../logger.ts";

// A checksum of the pins in application.yml, not an abstraction: bump both together. A mismatch means
// the container was restarted instead of recreated, a plugin jar failed to download, or a hand edit.
export const EXPECTED_PLUGINS: Readonly<Record<string, string>> = {
  "youtube-plugin": "bc878c2a02ef90dfde57325170004aaed93e169c",
  "lavasrc-plugin": "4.8.3",
  soundy: "2.0.0",
  "sponsorblock-plugin": "a2927b3",
};

export interface PluginMismatch {
  name: string;
  expected: string;
  actual: string | null;
}

export function findPluginMismatches(
  loaded: readonly { name: string; version: string }[] | undefined,
  expected: Readonly<Record<string, string>> = EXPECTED_PLUGINS,
): PluginMismatch[] {
  const byName = new Map((loaded ?? []).map((plugin) => [plugin.name, plugin.version]));
  return Object.entries(expected)
    .filter(([name, version]) => byName.get(name) !== version)
    .map(([name, version]) => ({ name, expected: version, actual: byName.get(name) ?? null }));
}

// Public nodes run their own plugins, and a node that has not reported its info yet says nothing about its config.
export function isConfigOutdated(
  mode: Config["lavalink"]["mode"],
  info: { plugins: readonly { name: string; version: string }[] } | null,
): boolean {
  return mode === "local" && info !== null && findPluginMismatches(info.plugins).length > 0;
}

export async function verifyNodePlugins(node: LavalinkNode): Promise<PluginMismatch[]> {
  const info = node.info ?? (await node.fetchInfo());
  const mismatches = findPluginMismatches(info?.plugins);
  if (mismatches.length === 0) {
    logger.debug("Lavalink plugin pins match this release");
    return mismatches;
  }
  for (const { name, expected, actual } of mismatches) {
    logger.warn(`Lavalink plugin drift: ${name} is ${actual ?? "not loaded"}, this release expects ${expected}`);
  }
  logger.warn(
    "The deployed Lavalink config does not match this release. Download application.yml again for this release, then recreate the container so it reads the new file:\n" +
      "  docker compose up -d --force-recreate lavalink",
  );
  return mismatches;
}
