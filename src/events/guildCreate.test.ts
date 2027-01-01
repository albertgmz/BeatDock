import { EventEmitter } from "node:events";
import { describe, expect, test } from "bun:test";
import type { Client } from "discord.js";
import type { BotContext } from "../discord/context.ts";
import { translator } from "../discord/text.ts";
import { guildCreate } from "./guildCreate.ts";

// The welcome message a new server gets.
async function welcome(hideProjectLinks: boolean): Promise<string> {
  const client = new EventEmitter();
  const { promise, resolve } = Promise.withResolvers<unknown>();
  guildCreate.register(client as unknown as Client, { t: translator("en"), config: { hideProjectLinks } } as unknown as BotContext);
  client.emit("guildCreate", {
    client: { user: { username: "Groovy Cat", displayAvatarURL: () => "https://cdn.discordapp.com/avatars/1/a.png" } },
    members: { me: {} },
    systemChannel: {
      permissionsFor: () => ({ has: () => true }),
      send: (message: unknown) => Promise.resolve(resolve(message)),
    },
  });
  return JSON.stringify(await promise);
}

describe("guildCreate", () => {
  test("welcomes under the bot's name, with a link to the repository", async () => {
    const sent = await welcome(false);
    expect(sent).toContain("Groovy Cat");
    expect(sent).toContain('"footer":{"text":"Groovy Cat"}');
    expect(sent).toContain('"url":"https://github.com/albertgmz/BeatDock"');
  });

  test("HIDE_PROJECT_LINKS removes the button", async () => {
    const sent = await welcome(true);
    expect(sent).toContain("Groovy Cat");
    expect(sent).not.toContain("github.com");
  });
});
