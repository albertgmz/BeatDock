import { describe, expect, test } from "bun:test";
import { deployCommands, deployTarget } from "./deploy.ts";

const APP = "1331033229125226516";
const GUILD = "123456789012345678";

describe("deployTarget", () => {
  test("no DEV_GUILD_ID registers globally, as 2.x", () => {
    expect(deployTarget(APP, undefined)).toEqual({ route: `/applications/${APP}/commands`, scope: "globally" });
  });

  test("DEV_GUILD_ID registers to that guild only", () => {
    expect(deployTarget(APP, GUILD)).toEqual({
      route: `/applications/${APP}/guilds/${GUILD}/commands`,
      scope: `to guild ${GUILD}`,
    });
  });
});

describe("deployCommands", () => {
  const command = (name: string, description = name) => ({ data: { name, toJSON: () => ({ name, description }) } });

  function fakeRest(result: unknown = []) {
    const calls: { route: string; body: unknown }[] = [];
    return {
      calls,
      put: (route: `/${string}`, options: { body: unknown }) => {
        calls.push({ route, body: options.body });
        return Promise.resolve(result);
      },
    };
  }

  test("puts every command once to the chosen route, skipping duplicate names", async () => {
    const rest = fakeRest();
    await deployCommands(rest, APP, [command("play"), command("skip"), command("play", "dupe")], GUILD);
    expect(rest.calls).toEqual([
      {
        route: `/applications/${APP}/guilds/${GUILD}/commands`,
        body: [
          { name: "play", description: "play" },
          { name: "skip", description: "skip" },
        ],
      },
    ]);
  });

  test("a failed deploy is logged, not thrown", async () => {
    const rest = { put: () => Promise.reject(new Error("401 Unauthorized")) };
    expect(await deployCommands(rest, APP, [command("play")], undefined)).toBeUndefined();
  });
});
