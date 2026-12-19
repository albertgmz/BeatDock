import { afterEach, describe, expect, test } from "bun:test";
import type { InteractionUpdateOptions } from "discord.js";
import { translator } from "../discord/text.ts";
import type { Database } from "bun:sqlite";
import { openDatabase } from "../db.ts";
import { type HistoryStore, openHistoryStore } from "../history/store.ts";
import { handleHistoryComponent } from "./history.ts";
import { components } from "./index.ts";

const t = translator("en");
const GUILD = "111111111111111111";

let db: Database | undefined;

afterEach(() => {
  db?.close();
  db = undefined;
});

function historyOf(count: number): HistoryStore {
  db = openDatabase(":memory:");
  const store = openHistoryStore(db);
  for (let i = 1; i <= count; i++) {
    store.record({
      guildId: GUILD,
      title: `Song ${i}`,
      author: "Artist",
      uri: null,
      source: null,
      durationMs: 0,
      requesterId: null,
      autoplay: false,
      playedAt: 1_700_000_000_000,
    });
  }
  return store;
}

function stub(customId: string, guildId: string | null = GUILD) {
  const updates: InteractionUpdateOptions[] = [];
  return {
    updates,
    customId,
    guildId,
    update: (options: InteractionUpdateOptions) => {
      updates.push(options);
      return Promise.resolve();
    },
  };
}

function footerOf(options: InteractionUpdateOptions | undefined): string | undefined {
  const [embed] = options?.embeds ?? [];
  return embed && "toJSON" in embed ? embed.toJSON().footer?.text : undefined;
}

describe("history page buttons", () => {
  test("show the page the button points at", async () => {
    const interaction = stub("history:next:2");
    await handleHistoryComponent(interaction, { history: historyOf(25), t });
    expect(interaction.updates).toHaveLength(1);
    expect(footerOf(interaction.updates[0])).toBe("Page 2/3 • 25 saved");
  });

  test("ignore a malformed page and a missing guild", async () => {
    const history = historyOf(25);
    const malformed = stub("history:next:abc");
    const noGuild = stub("history:next:2", null);
    await handleHistoryComponent(malformed, { history, t });
    await handleHistoryComponent(noGuild, { history, t });
    expect(malformed.updates).toEqual([]);
    expect(noGuild.updates).toEqual([]);
  });

  test("are routed by the history prefix", () => {
    expect(components.some((handler) => handler.prefix === "history")).toBe(true);
  });
});
