import type { LavalinkNode } from "lavalink-client";
import { logger } from "../logger.ts";

// A checksum of the pins in application.yml, not an abstraction: bump both together. A mismatch means
// the container was restarted instead of recreated, a plugin jar failed to download, or a hand edit.
export const EXPECTED_PLUGINS: Readonly<Record<string, string>> = {
  "youtube-plugin": "da1f471537f83683218efa09d29151497d002549",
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
