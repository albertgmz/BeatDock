import { describe, expect, test } from "bun:test";
import { voiceAction } from "./voiceStateUpdate.ts";

const BOT = "bot";
const bot = (channelId: string | null, humans = 0) => ({ id: BOT, channelId, humans });

describe("voiceAction", () => {
  test("the bot leaving voice tears the guild down", () => {
    expect(voiceAction({ userId: BOT, oldChannelId: "a", newChannelId: null }, bot(null))).toBe("teardown");
  });

  test("the bot joining or being moved is left to lavalink-client", () => {
    expect(voiceAction({ userId: BOT, oldChannelId: null, newChannelId: "a" }, bot("a"))).toBe("none");
    expect(voiceAction({ userId: BOT, oldChannelId: "a", newChannelId: "b" }, bot("b"))).toBe("none");
  });

  test("the last human leaving the bot's channel starts the empty-channel timer", () => {
    expect(voiceAction({ userId: "u", oldChannelId: "a", newChannelId: null }, bot("a", 0))).toBe("startEmptyTimer");
    expect(voiceAction({ userId: "u", oldChannelId: "a", newChannelId: "b" }, bot("a", 0))).toBe("startEmptyTimer");
  });

  test("a human (re)joining the bot's channel cancels it", () => {
    expect(voiceAction({ userId: "u", oldChannelId: null, newChannelId: "a" }, bot("a", 1))).toBe("cancelEmptyTimer");
  });

  test("other channels and a bot outside voice are ignored", () => {
    expect(voiceAction({ userId: "u", oldChannelId: "x", newChannelId: "y" }, bot("a", 0))).toBe("none");
    expect(voiceAction({ userId: "u", oldChannelId: "a", newChannelId: null }, bot(null))).toBe("none");
  });
});
