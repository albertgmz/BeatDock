import { expect, test } from "bun:test";
import { MessageFlags } from "discord.js";
import { translator } from "../discord/text.ts";
import { LOCALES } from "../i18n.ts";
import { embedOf, playbackStub } from "../testing/playbackStubs.ts";
import { buildHelpEmbed, helpCommand } from "./help.ts";
import { commands } from "./index.ts";

const bot = { name: "Groovy *Cat*", avatarUrl: "https://cdn.example/a.png" };

test("lists every registered command, and no other, in every language", () => {
  const names = commands.map((command) => command.data.name).sort();
  for (const locale of LOCALES) {
    const text = buildHelpEmbed(translator(locale), bot).toJSON().description ?? "";
    const listed = [...text.matchAll(/`\/([a-z0-9]+)`/g)].map((match) => match[1] ?? "");
    // The introduction names /play once more.
    expect({ locale, listed: [...new Set(listed)].sort() }).toEqual({ locale, listed: names });
    expect(text.length).toBeLessThan(4096);
  }
});

test("/help answers privately under the bot's own name", async () => {
  const interaction = Object.assign(playbackStub(), {
    client: { user: { username: bot.name, displayAvatarURL: () => bot.avatarUrl } },
  });
  await helpCommand.execute(interaction as never, { t: translator("en") } as never);
  expect(interaction.calls[0]?.options.flags).toBe(MessageFlags.Ephemeral);
  expect(embedOf(interaction.calls[0]?.options)).toMatchObject({ title: "Groovy \\*Cat\\* commands", thumbnail: { url: bot.avatarUrl } });
});
