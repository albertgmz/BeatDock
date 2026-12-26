import { expect, test } from "bun:test";
import { inviteUrl } from "./invite.ts";

test("invite URL asks for the permissions the bot uses, the voice channel status among them", () => {
  // SendMessages | EmbedLinks | Connect | Speak | ManageMessages | ReadMessageHistory | SetVoiceChannelStatus
  expect(inviteUrl("42")).toBe(
    "https://discord.com/oauth2/authorize?client_id=42&permissions=281474979948544&scope=bot%20applications.commands",
  );
});
