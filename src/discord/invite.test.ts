import { expect, test } from "bun:test";
import { inviteUrl } from "./invite.ts";

test("invite URL asks for the same permissions and scopes as 2.x", () => {
  // SendMessages | EmbedLinks | Connect | Speak | ManageMessages | ReadMessageHistory
  expect(inviteUrl("42")).toBe(
    "https://discord.com/oauth2/authorize?client_id=42&permissions=3237888&scope=bot%20applications.commands",
  );
});
