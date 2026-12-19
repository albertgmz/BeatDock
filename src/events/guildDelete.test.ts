import { afterEach, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { openDatabase } from "../db.ts";
import { openHistoryStore, type PlayedTrack } from "../history/store.ts";
import { openGuildSettings } from "../settings/store.ts";
import { GUILD, type LavalinkHarness, startLavalinkHarness, testContext } from "../testing/lavalinkHarness.ts";
import { leaveGuild } from "./guildDelete.ts";

let harness: LavalinkHarness | undefined;
let db: Database | undefined;

afterEach(async () => {
  await harness?.close();
  harness = undefined;
  db?.close();
  db = undefined;
});

const played = (guildId: string): PlayedTrack => ({
  guildId,
  title: "Song",
  author: "Artist",
  uri: null,
  source: null,
  durationMs: 1000,
  requesterId: "444444444444444444",
  autoplay: false,
  playedAt: 1_700_000_000_000,
});

test("removing the bot from a guild deletes its settings and its history", async () => {
  harness = await startLavalinkHarness([]);
  db = openDatabase(":memory:");
  const settings = openGuildSettings(db);
  const history = openHistoryStore(db);
  settings.setAlwaysOn(GUILD, true, { voiceChannelId: "222222222222222222", textChannelId: "333333333333333333" });
  settings.setAlwaysOn("999999999999999999", true);
  history.record(played(GUILD));
  history.record(played("999999999999999999"));
  const ctx = { ...testContext(harness.manager), settings, history, client: { user: null }, playerMessages: { delete: () => Promise.resolve() } };

  leaveGuild(ctx, GUILD);

  expect(settings.listAlwaysOn().map((row) => row.guildId)).toEqual(["999999999999999999"]);
  expect(history.count(GUILD)).toBe(0);
  expect(history.count("999999999999999999")).toBe(1);
});
