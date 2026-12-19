import { describe, expect, test } from "bun:test";
import { isLavalinkPacket, finishWithin } from "./runtime.ts";

describe("finishWithin", () => {
  test("reports work that finishes before the deadline", async () => {
    expect(await finishWithin(Promise.resolve(), 50)).toBe("complete");
  });

  test("gives up at the deadline", async () => {
    expect(await finishWithin(new Promise<void>(() => {}), 10)).toBe("timeout");
  });

  test("failed work still counts as finished", async () => {
    expect(await finishWithin(Promise.reject(new Error("x")), 50)).toBe("complete");
  });
});

describe("isLavalinkPacket", () => {
  test("forwards voice and channel-delete gateway packets only", () => {
    expect(isLavalinkPacket({ t: "VOICE_STATE_UPDATE", d: {} })).toBe(true);
    expect(isLavalinkPacket({ t: "VOICE_SERVER_UPDATE", d: {} })).toBe(true);
    expect(isLavalinkPacket({ t: "CHANNEL_DELETE", d: {} })).toBe(true);
    expect(isLavalinkPacket({ t: "MESSAGE_CREATE", d: {} })).toBe(false);
    expect(isLavalinkPacket({ t: "VOICE_STATE_UPDATE" })).toBe(false);
    expect(isLavalinkPacket(null)).toBe(false);
  });
});
