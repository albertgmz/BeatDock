import { describe, expect, test } from "bun:test";
import { driftMeter, errorSummary, isLavalinkPacket, finishWithin } from "./runtime.ts";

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

describe("errorSummary", () => {
  test("is the message and the code on one line, without the stack", () => {
    const invalidToken = Object.assign(new Error("An invalid token was provided."), { code: "TokenInvalid" });
    expect(errorSummary(invalidToken)).toBe("An invalid token was provided. (TokenInvalid)");
    expect(errorSummary(Object.assign(new Error("Unknown Application"), { code: 10002 }))).toBe("Unknown Application (10002)");
  });

  test("an error without a code is just its message; anything else is stringified", () => {
    expect(errorSummary(new Error("boom"))).toBe("boom");
    expect(errorSummary("plain")).toBe("plain");
  });
});

describe("driftMeter", () => {
  test("is how much later than the interval each call came, never negative", () => {
    let clock = 1000;
    const drift = driftMeter(100, () => clock);
    clock += 100;
    expect(drift()).toBe(0);
    clock += 350;
    expect(drift()).toBe(250);
    clock += 90;
    expect(drift()).toBe(0);
  });
});
