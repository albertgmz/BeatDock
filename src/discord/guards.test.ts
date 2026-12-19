import { describe, expect, test } from "bun:test";
import { MessageFlags } from "discord.js";
import { interactionStub } from "../testing/discordStubs.ts";
import { isPermitted, lavalinkErrorKey, memberRoleIds, playerRefusal, requireAdmin, sameVoiceRefusal } from "./guards.ts";
import { translator } from "./text.ts";

const t = translator("en");

describe("isPermitted", () => {
  const member = (roleIds: string[], isAdmin = false) => ({ isAdmin, roleIds });

  test("everyone is allowed when ALLOWED_ROLES is empty", () => {
    expect(isPermitted(member([]), [])).toBe(true);
  });

  test("admins are always allowed", () => {
    expect(isPermitted(member([], true), ["1"])).toBe(true);
  });

  test("a member needs one of the allowed roles", () => {
    expect(isPermitted(member(["2", "1"]), ["1"])).toBe(true);
    expect(isPermitted(member(["2"]), ["1"])).toBe(false);
  });
});

describe("memberRoleIds", () => {
  test("reads cached members and raw API members", () => {
    expect(memberRoleIds({ roles: { cache: new Map([["1", {}], ["2", {}]]) } })).toEqual(["1", "2"]);
    expect(memberRoleIds({ roles: ["3"] })).toEqual(["3"]);
    expect(memberRoleIds(null)).toEqual([]);
  });
});

describe("playerRefusal", () => {
  const player = { queue: { tracks: [1] } };
  const empty = { queue: { tracks: [] } };

  test("Lavalink being down comes first", () => {
    expect(playerRefusal({ available: false, player: undefined })).toBe("LAVALINK_UNAVAILABLE");
  });

  test("no player means nothing is playing", () => {
    expect(playerRefusal({ available: true, player: undefined })).toBe("NOTHING_PLAYING");
  });

  test("requireQueue refuses an empty queue only when asked", () => {
    expect(playerRefusal({ available: true, player: empty, requireQueue: true })).toBe("QUEUE_EMPTY");
    expect(playerRefusal({ available: true, player: empty })).toBeUndefined();
    expect(playerRefusal({ available: true, player, requireQueue: true })).toBeUndefined();
  });
});

describe("sameVoiceRefusal", () => {
  test("the member must be in the player's voice channel", () => {
    expect(sameVoiceRefusal("1", "1")).toBeUndefined();
    expect(sameVoiceRefusal("2", "1")).toBe("NOT_IN_VOICE");
    expect(sameVoiceRefusal(null, "1")).toBe("NOT_IN_VOICE");
    expect(sameVoiceRefusal("1", null)).toBe("NOT_IN_VOICE");
  });
});

describe("lavalinkErrorKey", () => {
  test("timeouts", () => {
    const timeout = new Error("x");
    timeout.name = "TimeoutError";
    expect(lavalinkErrorKey(timeout)).toBe("LAVALINK_TIMEOUT");
    expect(lavalinkErrorKey(new Error("The operation was aborted due to timeout"))).toBe("LAVALINK_TIMEOUT");
  });

  test("no node", () => {
    expect(lavalinkErrorKey(new Error("No available Node was found"))).toBe("LAVALINK_UNAVAILABLE");
    expect(lavalinkErrorKey(new Error("Unable to connect to node"))).toBe("LAVALINK_UNAVAILABLE");
  });

  test("anything else", () => {
    expect(lavalinkErrorKey(new Error("boom"))).toBe("GENERIC_ERROR");
    expect(lavalinkErrorKey("boom")).toBe("GENERIC_ERROR");
  });
});

describe("requireAdmin", () => {
  test("lets an administrator through without replying", async () => {
    const interaction = interactionStub({ admin: true });
    expect(await requireAdmin(interaction, t)).toBe(true);
    expect(interaction.sent).toEqual([]);
  });

  test("refuses anyone else, privately, even with an allowed role", async () => {
    const interaction = interactionStub({ roles: ["777"] });
    expect(await requireAdmin(interaction, t)).toBe(false);
    expect(interaction.sent).toEqual([
      { method: "reply", content: "Only server administrators can use this command.", flags: MessageFlags.Ephemeral },
    ]);
  });
});
