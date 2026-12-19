import { describe, expect, test } from "bun:test";
import { MessageFlags, RESTJSONErrorCodes } from "discord.js";
import { components } from "../interactions/index.ts";
import { discordError, type InteractionStub, interactionStub } from "../testing/discordStubs.ts";
import { routeCommand, routeComponent } from "./router.ts";
import { translator } from "./text.ts";

const ctx = (allowedRoles: string[] = []) => ({ t: translator("en"), config: { allowedRoles } });
type Ctx = ReturnType<typeof ctx>;

function commandMap(run: (interaction: InteractionStub, context: Ctx) => Promise<void>) {
  return new Map([["play", { execute: run }]]);
}

describe("routeCommand", () => {
  test("runs the command with the interaction and the context", async () => {
    const seen: string[] = [];
    const context = ctx();
    await routeCommand(interactionStub(), context, commandMap((interaction, c) => {
      seen.push(interaction.commandName);
      expect(c).toBe(context);
      return Promise.resolve();
    }));
    expect(seen).toEqual(["play"]);
  });

  test("ignores unknown commands", async () => {
    const interaction = interactionStub({ commandName: "nope" });
    await routeCommand(interaction, ctx(), commandMap(() => Promise.reject(new Error("must not run"))));
    expect(interaction.sent).toEqual([]);
  });

  test("checks ALLOWED_ROLES before running", async () => {
    let ran = false;
    const interaction = interactionStub({ roles: ["2"] });
    await routeCommand(interaction, ctx(["1"]), commandMap(() => {
      ran = true;
      return Promise.resolve();
    }));
    expect(ran).toBe(false);
    expect(interaction.sent).toEqual([
      { method: "reply", content: "You don't have permission to use this bot.", flags: MessageFlags.Ephemeral },
    ]);
  });

  test("members with an allowed role and admins pass", async () => {
    let runs = 0;
    const run = commandMap(() => {
      runs += 1;
      return Promise.resolve();
    });
    await routeCommand(interactionStub({ roles: ["1"] }), ctx(["1"]), run);
    await routeCommand(interactionStub({ admin: true }), ctx(["1"]), run);
    expect(runs).toBe(2);
  });

  test("a failing command gets the generic error, as a follow-up once deferred", async () => {
    const fresh = interactionStub();
    const deferred = interactionStub({ deferred: true });
    const failing = commandMap(() => Promise.reject(new Error("boom")));
    await routeCommand(fresh, ctx(), failing);
    await routeCommand(deferred, ctx(), failing);
    const error = "There was an error while executing this command!";
    expect(fresh.sent).toEqual([{ method: "reply", content: error, flags: MessageFlags.Ephemeral }]);
    expect(deferred.sent).toEqual([{ method: "followUp", content: error, flags: MessageFlags.Ephemeral }]);
  });

  test("an expired interaction is swallowed without a reply", async () => {
    const interaction = interactionStub();
    await routeCommand(interaction, ctx(), commandMap(() => Promise.reject(discordError(RESTJSONErrorCodes.UnknownInteraction))));
    expect(interaction.sent).toEqual([]);
  });

  test("a reply that fails too does not escape the router", async () => {
    const interaction = interactionStub({ replyError: new Error("gone") });
    const outcome = routeCommand(interaction, ctx(), commandMap(() => Promise.reject(new Error("boom"))));
    expect(await outcome).toBeUndefined();
  });
});

describe("routeComponent", () => {
  const record = (seen: string[], prefix: string) => ({
    prefix,
    handle: (i: InteractionStub) => {
      seen.push(`${prefix} ${i.customId}`);
      return Promise.resolve();
    },
  });
  const handlers = (seen: string[]) => [record(seen, "player"), record(seen, "queue")];

  test("dispatches by the custom id's first segment", async () => {
    const seen: string[] = [];
    await routeComponent(interactionStub({ customId: "queue:next:2" }), ctx(), handlers(seen));
    await routeComponent(interactionStub({ customId: "player:skip" }), ctx(), handlers(seen));
    expect(seen).toEqual(["queue queue:next:2", "player player:skip"]);
  });

  test("a prefix must match the whole segment", async () => {
    const seen: string[] = [];
    await routeComponent(interactionStub({ customId: "players:skip" }), ctx(), handlers(seen));
    expect(seen).toEqual([]);
  });

  test("checks ALLOWED_ROLES before dispatching", async () => {
    const seen: string[] = [];
    const interaction = interactionStub({ customId: "player:stop" });
    await routeComponent(interaction, ctx(["1"]), handlers(seen));
    expect(seen).toEqual([]);
    expect(interaction.sent[0]?.content).toBe("You don't have permission to use this bot.");
  });

  test("a failing handler gets the button error; an expired one is swallowed", async () => {
    const failing = interactionStub({ customId: "player:skip" });
    const expired = interactionStub({ customId: "player:skip" });
    await routeComponent(failing, ctx(), [{ prefix: "player", handle: () => Promise.reject(new Error("boom")) }]);
    await routeComponent(expired, ctx(), [
      { prefix: "player", handle: () => Promise.reject(discordError(RESTJSONErrorCodes.UnknownInteraction)) },
    ]);
    expect(failing.sent).toEqual([{ method: "reply", content: "Error processing button", flags: MessageFlags.Ephemeral }]);
    expect(expired.sent).toEqual([]);
  });
});

describe("component registry", () => {
  test("prefixes are unique", () => {
    const prefixes = components.map((handler) => handler.prefix);
    expect(new Set(prefixes).size).toBe(prefixes.length);
  });
});
