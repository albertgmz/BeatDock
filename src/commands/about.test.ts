import { describe, expect, test } from "bun:test";
import { translator } from "../discord/text.ts";
import { recordingInteraction } from "../testing/lavalinkHarness.ts";
import { aboutCommand, type AboutStats, buildAboutEmbed, formatUptime } from "./about.ts";

const t = translator("en");

describe("formatUptime", () => {
  test("shows only the units that are not zero, seconds always", () => {
    expect(formatUptime(0)).toBe("0s");
    expect(formatUptime(59_999)).toBe("59s");
    expect(formatUptime(3_600_000)).toBe("1h 0s");
    expect(formatUptime(90_061_000)).toBe("1d 1h 1m 1s");
  });
});

describe("buildAboutEmbed", () => {
  const stats: AboutStats = {
    botName: "Groovy Cat",
    version: "3.0.0",
    servers: 4,
    activePlayers: 2,
    pingMs: 42.6,
    uptimeMs: 61_000,
    runtime: "1.4.4",
    platform: "linux",
    avatarUrl: "https://cdn.discordapp.com/avatars/1/a.png",
  };

  test("lists version, servers, players, latency and system info", () => {
    const embed = buildAboutEmbed(stats, t).toJSON();
    expect(embed.title).toBe("About Groovy Cat");
    expect(embed.thumbnail?.url).toBe(stats.avatarUrl);
    expect(embed.fields).toEqual([
      { name: "📊 General", value: "**Version:** `v3.0.0`\n**Servers:** `4`\n**Active Players:** `2`", inline: true },
      { name: "📈 Latency", value: "**API:** `43ms`", inline: true },
      { name: "⚙️ System", value: "**Uptime:** `1m 1s`\n**Bun:** `v1.4.4`\n**Platform:** `linux`", inline: false },
    ]);
    expect(embed.footer?.text).toBe("Groovy Cat - High-Quality Music Experience");
  });

  test("a ping of -1 means the first heartbeat has not been acknowledged yet", () => {
    const embed = buildAboutEmbed({ ...stats, pingMs: -1 }, t).toJSON();
    expect(embed.fields?.[1]?.value).toBe("**API:** `Pinging...`");
  });
});

describe("aboutCommand", () => {
  async function reply(hideProjectLinks: boolean): Promise<string> {
    const user = { username: "Groovy Cat", displayAvatarURL: () => "https://cdn.discordapp.com/avatars/1/a.png" };
    const interaction = Object.assign(recordingInteraction(), {
      client: { user, uptime: 1000, ws: { ping: 5 }, guilds: { cache: { size: 1 } } },
    });
    const ctx = { t, state: { activeCount: 0 }, config: { hideProjectLinks } };
    await aboutCommand.execute(interaction as never, ctx as never);
    return JSON.stringify(interaction.responses[1]?.options);
  }

  test("links to the repository and its issues", async () => {
    const sent = await reply(false);
    expect(sent).toContain("About Groovy Cat");
    expect(sent).toContain('"url":"https://github.com/albertgmz/BeatDock"');
    expect(sent).toContain('"url":"https://github.com/albertgmz/BeatDock/issues"');
  });

  test("HIDE_PROJECT_LINKS removes the buttons", async () => {
    const sent = await reply(true);
    expect(sent).toContain("About Groovy Cat");
    expect(sent).not.toContain("github.com");
  });
});
