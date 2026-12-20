import { describe, expect, test } from "bun:test";
import { botEnv, projectName, publishedPort } from "./dev.ts";

describe("projectName", () => {
  test("is stable for a path and differs between worktrees with the same folder name", () => {
    expect(projectName("/a/murre")).toBe(projectName("/a/murre"));
    expect(projectName("/a/murre")).not.toBe(projectName("/b/murre"));
  });

  test("is a valid compose project name for any folder name", () => {
    expect(projectName("/a/My Worktree.v2")).toMatch(/^beatdock-my-worktree-v2-[0-9a-f]{8}$/);
  });
});

describe("publishedPort", () => {
  test("reads the port from `docker compose port` output", () => {
    expect(publishedPort("127.0.0.1:32768\n")).toBe(32768);
  });

  test.each(["", ":0\n", "no such service"])("is undefined when nothing is published (%p)", (output) => {
    expect(publishedPort(output)).toBeUndefined();
  });
});

describe("botEnv", () => {
  const ports = { lavalink: 40001, bgutil: 40002, api: 40003 };

  test("points the bot at this worktree's containers, ports and heartbeat file", () => {
    expect(botEnv("beatdock-x", ports, { LAVALINK_HOST: "lavalink", LAVALINK_PORT: "2333" })).toMatchObject({
      LAVALINK_HOST: "127.0.0.1",
      LAVALINK_PORT: "40001",
      LAVALINK_PASSWORD: "youshallnotpass",
      BGUTIL_URL: "http://127.0.0.1:40002",
      API_PORT: "40003",
      HEALTHCHECK_HEARTBEAT_PATH: "/tmp/beatdock-x-alive",
    });
  });

  test("keeps a password set in .env", () => {
    expect(botEnv("beatdock-x", ports, { LAVALINK_PASSWORD: "secret" }).LAVALINK_PASSWORD).toBe("secret");
  });
});
