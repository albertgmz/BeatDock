import { describe, expect, test } from "bun:test";
import { ConfigError, loadConfig } from "./config.ts";

const BASE = { TOKEN: "discord-token" };

function errorOf(env: Record<string, string | undefined>): ConfigError {
  try {
    loadConfig(env);
  } catch (error) {
    if (error instanceof ConfigError) return error;
    throw error;
  }
  throw new Error("expected loadConfig to throw");
}

describe("loadConfig defaults", () => {
  test("only TOKEN set gives the 2.x defaults and public Lavalink", () => {
    expect(loadConfig(BASE)).toEqual({
      token: "discord-token",
      allowedRoles: [],
      autoplayDefault: false,
      autoplayTargetCount: 25,
      defaultLanguage: "en",
      defaultSearchPlatform: "ytmsearch",
      defaultVolume: 80,
      emptyChannelDestroyMs: 60000,
      queueEmptyDestroyMs: 30000,
      healthcheckHeartbeatPath: "/tmp/beatdock-alive",
      databasePath: "data/beatdock.sqlite",
      lavalink: { mode: "public" },
      logLevel: "info",
      publicNodeHostAllowlist: [],
      hideProjectLinks: false,
      sponsorBlock: false,
      voiceChannelStatus: false,
      voteSkip: false,
    });
  });

  test("blank values are treated as unset", () => {
    const config = loadConfig({
      ...BASE,
      DEFAULT_LANGUAGE: "",
      DEFAULT_VOLUME: " ",
      AUTOPLAY_DEFAULT: "",
      QUEUE_EMPTY_DESTROY_MS: "",
      HEALTHCHECK_HEARTBEAT_PATH: "",
      DEFAULT_SEARCH_PLATFORM: "",
      LOG_LEVEL: "",
    });
    expect(config.defaultLanguage).toBe("en");
    expect(config.defaultVolume).toBe(80);
    expect(config.autoplayDefault).toBe(false);
    expect(config.queueEmptyDestroyMs).toBe(30000);
    expect(config.healthcheckHeartbeatPath).toBe("/tmp/beatdock-alive");
    expect(config.defaultSearchPlatform).toBe("ytmsearch");
    expect(config.logLevel).toBe("info");
  });
});

describe("loadConfig parsing", () => {
  test("parses every variable", () => {
    const config = loadConfig({
      TOKEN: "t",
      ALLOWED_ROLES: " 123, ,456 ,",
      AUTOPLAY_DEFAULT: "true",
      AUTOPLAY_TARGET_COUNT: "10",
      DEFAULT_LANGUAGE: "pt-BR",
      DEFAULT_SEARCH_PLATFORM: "SCSEARCH",
      DEFAULT_VOLUME: "0",
      EMPTY_CHANNEL_DESTROY_MS: "0",
      QUEUE_EMPTY_DESTROY_MS: "1500",
      HEALTHCHECK_HEARTBEAT_PATH: "/run/alive",
      LOG_LEVEL: "DEBUG",
      PUBLIC_NODE_HOST_ALLOWLIST: " Lava.Example.com. ,*.Nodes.Example ,[::1],",
      SPONSORBLOCK_ENABLED: "true",
      VOICE_CHANNEL_STATUS: "true",
      HIDE_PROJECT_LINKS: "true",
    });
    expect(config).toMatchObject({
      allowedRoles: ["123", "456"],
      hideProjectLinks: true,
      autoplayDefault: true,
      autoplayTargetCount: 10,
      defaultLanguage: "pt-BR",
      defaultSearchPlatform: "scsearch",
      defaultVolume: 0,
      emptyChannelDestroyMs: 0,
      queueEmptyDestroyMs: 1500,
      healthcheckHeartbeatPath: "/run/alive",
      logLevel: "debug",
      publicNodeHostAllowlist: ["lava.example.com", "*.nodes.example", "::1"],
      sponsorBlock: true,
      voiceChannelStatus: true,
    });
  });

  test("AUTOPLAY_DEFAULT=false is false", () => {
    expect(loadConfig({ ...BASE, AUTOPLAY_DEFAULT: "false" }).autoplayDefault).toBe(false);
  });

  test("DEFAULT_VOLUME accepts the upper bound", () => {
    expect(loadConfig({ ...BASE, DEFAULT_VOLUME: "100" }).defaultVolume).toBe(100);
  });
});

describe("loadConfig Lavalink mode", () => {
  const LOCAL = { LAVALINK_HOST: "lavalink", LAVALINK_PORT: "2333", LAVALINK_PASSWORD: "youshallnotpass" };

  test("all three set means local", () => {
    expect(loadConfig({ ...BASE, ...LOCAL }).lavalink).toEqual({
      mode: "local",
      host: "lavalink",
      port: 2333,
      password: "youshallnotpass",
    });
  });

  test.each(["LAVALINK_HOST", "LAVALINK_PORT", "LAVALINK_PASSWORD"])("%s missing or blank means public", (name) => {
    expect(loadConfig({ ...BASE, ...LOCAL, [name]: undefined }).lavalink).toEqual({ mode: "public" });
    expect(loadConfig({ ...BASE, ...LOCAL, [name]: "  " }).lavalink).toEqual({ mode: "public" });
  });

  test.each(["abc", "0", "65536", "23.5"])("local mode rejects LAVALINK_PORT=%s", (port) => {
    expect(errorOf({ ...BASE, ...LOCAL, LAVALINK_PORT: port }).message).toContain("LAVALINK_PORT");
  });
});

describe("loadConfig poToken refresh", () => {
  const LOCAL = { LAVALINK_HOST: "lavalink", LAVALINK_PORT: "2333", LAVALINK_PASSWORD: "youshallnotpass" };

  test("local mode defaults to the compose bgutil provider every 30 minutes", () => {
    expect(loadConfig({ ...BASE, ...LOCAL }).potRefresh).toEqual({
      bgutilUrl: "http://bgutil-provider:4416",
      intervalMs: 1_800_000,
    });
  });

  test("public mode has no refresher", () => {
    expect(loadConfig({ ...BASE, BGUTIL_URL: "http://pot:4416", POT_REFRESH_INTERVAL: "60" }).potRefresh).toBeUndefined();
  });

  test("parses BGUTIL_URL and POT_REFRESH_INTERVAL in seconds", () => {
    expect(loadConfig({ ...BASE, ...LOCAL, BGUTIL_URL: " https://pot.example:8443/ ", POT_REFRESH_INTERVAL: "60" }).potRefresh).toEqual({
      bgutilUrl: "https://pot.example:8443",
      intervalMs: 60_000,
    });
  });

  test.each([
    ["POT_REFRESH_INTERVAL", "59"],
    ["POT_REFRESH_INTERVAL", "abc"],
    ["POT_REFRESH_INTERVAL", "90.5"],
    ["BGUTIL_URL", "bgutil-provider:4416"],
    ["BGUTIL_URL", "ftp://bgutil-provider:4416"],
    ["BGUTIL_URL", "not a url"],
  ])("local mode rejects %s=%s", (name, value) => {
    const error = errorOf({ ...BASE, ...LOCAL, [name]: value });
    expect(error.message).toContain(name);
    expect(error.message).toContain(value);
  });
});

describe("loadConfig validation", () => {
  test("TOKEN is required", () => {
    expect(errorOf({}).message).toContain("TOKEN");
    expect(errorOf({ TOKEN: "   " }).message).toContain("TOKEN");
  });

  test.each([
    ["AUTOPLAY_DEFAULT", "yes"],
    ["AUTOPLAY_TARGET_COUNT", "0"],
    ["AUTOPLAY_TARGET_COUNT", "abc"],
    ["AUTOPLAY_TARGET_COUNT", "2.5"],
    ["DEFAULT_LANGUAGE", "fr"],
    ["DEFAULT_SEARCH_PLATFORM", "nosuchsearch"],
    ["DEFAULT_VOLUME", "abc"],
    ["DEFAULT_VOLUME", "-1"],
    ["DEFAULT_VOLUME", "101"],
    ["EMPTY_CHANNEL_DESTROY_MS", "-1"],
    ["EMPTY_CHANNEL_DESTROY_MS", "soon"],
    ["QUEUE_EMPTY_DESTROY_MS", "-1"],
    ["QUEUE_EMPTY_DESTROY_MS", "1e3"],
    ["LOG_LEVEL", "verbose"],
  ])("rejects %s=%s", (name, value) => {
    const error = errorOf({ ...BASE, [name]: value });
    expect(error.message).toContain(name);
    expect(error.message).toContain(value);
  });

  test("lists every invalid variable at once", () => {
    const message = errorOf({
      DEFAULT_VOLUME: "loud",
      DEFAULT_LANGUAGE: "fr",
      LOG_LEVEL: "verbose",
    }).message;
    for (const name of ["TOKEN", "DEFAULT_VOLUME", "DEFAULT_LANGUAGE", "LOG_LEVEL"]) {
      expect(message).toContain(name);
    }
  });

  test("never echoes secret values", () => {
    const message = errorOf({
      TOKEN: "super-secret-token",
      LAVALINK_HOST: "h",
      LAVALINK_PORT: "bad-port",
      LAVALINK_PASSWORD: "super-secret-pass",
      DEFAULT_VOLUME: "x",
    }).message;
    expect(message).not.toContain("super-secret-token");
    expect(message).not.toContain("super-secret-pass");
  });

  test("removed 2.x reconnect variables are ignored, not part of Config", () => {
    const config = loadConfig({ ...BASE, LAVALINK_MAX_RECONNECT_ATTEMPTS: "nonsense" });
    expect(Object.keys(config).some((key) => key.toLowerCase().includes("reconnect"))).toBe(false);
  });
});

describe("loadConfig DEV_GUILD_ID", () => {
  test("unset or blank means global command registration", () => {
    expect(loadConfig(BASE).devGuildId).toBeUndefined();
    expect(loadConfig({ ...BASE, DEV_GUILD_ID: " " }).devGuildId).toBeUndefined();
  });

  test("a guild id is kept", () => {
    expect(loadConfig({ ...BASE, DEV_GUILD_ID: " 123456789012345678 " }).devGuildId).toBe("123456789012345678");
  });

  test("anything but a snowflake is rejected", () => {
    expect(errorOf({ ...BASE, DEV_GUILD_ID: "my-guild" }).message).toContain(
      'DEV_GUILD_ID: must be a Discord guild id (digits only) (got "my-guild")',
    );
  });
});

describe("loadConfig DATABASE_PATH", () => {
  test("defaults to data/beatdock.sqlite, blank included", () => {
    expect(loadConfig(BASE).databasePath).toBe("data/beatdock.sqlite");
    expect(loadConfig({ ...BASE, DATABASE_PATH: " " }).databasePath).toBe("data/beatdock.sqlite");
  });

  test("keeps a configured path", () => {
    expect(loadConfig({ ...BASE, DATABASE_PATH: " /var/lib/beatdock/history.sqlite " }).databasePath).toBe("/var/lib/beatdock/history.sqlite");
  });
});

describe("loadConfig web API", () => {
  test("is off without API_TOKEN", () => {
    expect(loadConfig({ ...BASE, API_PORT: "1234" }).api).toBeUndefined();
  });

  test("API_TOKEN alone listens on loopback", () => {
    expect(loadConfig({ ...BASE, API_TOKEN: "secret" }).api).toEqual({ token: "secret", host: "127.0.0.1", port: 38417 });
  });

  test("reads host and port, rejecting a bad port", () => {
    const env = { ...BASE, API_TOKEN: "secret", API_HOST: "0.0.0.0" };
    expect(loadConfig({ ...env, API_PORT: "8080" }).api).toMatchObject({ host: "0.0.0.0", port: 8080 });
    expect(errorOf({ ...env, API_PORT: "70000" }).message).toContain("API_PORT");
  });
});

test("VOTE_SKIP is off unless set to true", () => {
  expect(loadConfig({ TOKEN: "t" }).voteSkip).toBe(false);
  expect(loadConfig({ TOKEN: "t", VOTE_SKIP: "true" }).voteSkip).toBe(true);
});
