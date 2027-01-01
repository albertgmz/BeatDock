import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { LavalinkManager, type LavalinkNode } from "lavalink-client";
import { type FakeLavalink, startFakeLavalink } from "../testing/fakeLavalink.ts";
import { EXPECTED_PLUGINS, findPluginMismatches, isConfigOutdated, verifyNodePlugins } from "./pluginCheck.ts";

describe("findPluginMismatches", () => {
  test("reports nothing when every pin matches", () => {
    const loaded = [
      { name: "youtube-plugin", version: "abc" },
      { name: "lavasrc-plugin", version: "4.8.1" },
    ];
    expect(findPluginMismatches(loaded, { "youtube-plugin": "abc", "lavasrc-plugin": "4.8.1" })).toEqual([]);
  });

  test("reports a version drift with both versions", () => {
    const out = findPluginMismatches([{ name: "youtube-plugin", version: "1.18.1" }], { "youtube-plugin": "abc" });
    expect(out).toEqual([{ name: "youtube-plugin", expected: "abc", actual: "1.18.1" }]);
  });

  test("reports a plugin that did not load at all", () => {
    expect(findPluginMismatches([], { "youtube-plugin": "abc" })).toEqual([
      { name: "youtube-plugin", expected: "abc", actual: null },
    ]);
  });

  test("tolerates a missing plugin list", () => {
    expect(findPluginMismatches(undefined, { x: "1" })).toEqual([{ name: "x", expected: "1", actual: null }]);
    expect(findPluginMismatches(undefined, {})).toEqual([]);
  });

  test("defaults to the pins in application.yml", async () => {
    const yml = await Bun.file(new URL("../../application.yml", import.meta.url)).text();
    const pins: Record<string, string> = {};
    // A JitPack artifact reports another name and version than its coordinates; its line says which.
    const pattern = /dependency:\s*"[^:"]+:([^:"]+):([^"]+)"(?:\s*# loads as (\S+) (\S+))?/g;
    for (const [, artifact, pin, reportedName, reportedVersion] of yml.matchAll(pattern)) {
      const name = reportedName ?? artifact;
      const version = reportedVersion ?? pin;
      if (name && version) pins[name] = version;
    }
    expect(EXPECTED_PLUGINS).toEqual(pins);
  });
});

describe("isConfigOutdated", () => {
  const pinned = Object.entries(EXPECTED_PLUGINS).map(([name, version]) => ({ name, version }));

  test("is true only for a local Lavalink with other plugins", () => {
    expect(isConfigOutdated("local", { plugins: [{ name: "youtube-plugin", version: "old" }] })).toBe(true);
    expect(isConfigOutdated("local", { plugins: pinned })).toBe(false);
    expect(isConfigOutdated("public", { plugins: [] })).toBe(false);
  });

  test("is false while the node has not said which plugins it runs", () => {
    expect(isConfigOutdated("local", null)).toBe(false);
  });
});

describe("verifyNodePlugins against a Lavalink node", () => {
  let fake: FakeLavalink | undefined;
  let manager: LavalinkManager | undefined;

  afterEach(async () => {
    for (const node of [...(manager?.nodeManager.nodes.values() ?? [])]) node.destroy();
    await fake?.stop();
  });

  async function connect(plugins: { name: string; version: string }[]): Promise<LavalinkNode> {
    fake = await startFakeLavalink({ plugins });
    const server = fake;
    manager = new LavalinkManager({
      nodes: [{ host: "127.0.0.1", port: server.port, authorization: server.password, id: "n", retryDelay: 50 }],
      sendToShard: () => undefined,
    });
    const connected = new Promise<LavalinkNode>((resolve) => manager?.nodeManager.once("connect", resolve));
    await manager.init({ id: "1", username: "test" });
    return connected;
  }

  test("stays quiet when the node runs the pinned plugins", async () => {
    const node = await connect(Object.entries(EXPECTED_PLUGINS).map(([name, version]) => ({ name, version })));
    const warn = spyOn(console, "warn");
    expect(await verifyNodePlugins(node)).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  test("warns per drifted plugin and says to download application.yml again and recreate the container", async () => {
    const node = await connect([{ name: "youtube-plugin", version: "old" }]);
    const warn = spyOn(console, "warn").mockImplementation(() => undefined);
    const mismatches = await verifyNodePlugins(node);
    const lines = warn.mock.calls.map((args) => args.join(" "));
    warn.mockRestore();

    expect(mismatches.map((m) => m.name)).toEqual(["youtube-plugin", "lavasrc-plugin", "soundy", "sponsorblock-plugin"]);
    expect(lines.some((line) => line.includes("youtube-plugin is old"))).toBe(true);
    expect(lines.some((line) => line.includes("lavasrc-plugin is not loaded"))).toBe(true);
    expect(lines.some((line) => line.includes("Download application.yml again"))).toBe(true);
    expect(lines.some((line) => line.includes("docker compose up -d --force-recreate lavalink"))).toBe(true);
  });
});
