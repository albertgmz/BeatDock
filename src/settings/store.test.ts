import { afterEach, describe, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../db.ts";
import { type GuildSettingsStore, openGuildSettings } from "./store.ts";

const GUILD = "111111111111111111";
const OTHER = "999999999999999999";
const CHANNELS = { voiceChannelId: "222222222222222222", textChannelId: "333333333333333333" };
const DEFAULTS = { alwaysOn: false, voiceChannelId: null, textChannelId: null };

let db: Database | undefined;
let tempDir: string | undefined;

afterEach(() => {
  db?.close();
  db = undefined;
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
  tempDir = undefined;
});

function memoryStore(): GuildSettingsStore {
  db = openDatabase(":memory:");
  return openGuildSettings(db);
}

describe("openGuildSettings", () => {
  test("a guild without a row reads as the defaults", () => {
    expect(memoryStore().get(GUILD)).toEqual(DEFAULTS);
  });

  test("turning 24/7 on stores the flag and the channels", () => {
    const settings = memoryStore();
    settings.setAlwaysOn(GUILD, true, CHANNELS);
    expect(settings.get(GUILD)).toEqual({ alwaysOn: true, ...CHANNELS });
    expect(settings.get(OTHER)).toEqual(DEFAULTS);
  });

  test("turning it on without channels stores only the flag", () => {
    const settings = memoryStore();
    settings.setAlwaysOn(GUILD, true);
    expect(settings.get(GUILD)).toEqual({ ...DEFAULTS, alwaysOn: true });
  });

  test("turning it off clears the stored channels", () => {
    const settings = memoryStore();
    settings.setAlwaysOn(GUILD, true, CHANNELS);
    settings.setAlwaysOn(GUILD, false);
    expect(settings.get(GUILD)).toEqual(DEFAULTS);
  });

  test("setChannels keeps the flag and replaces the channels", () => {
    const settings = memoryStore();
    settings.setAlwaysOn(GUILD, true, CHANNELS);
    settings.setChannels(GUILD, "555555555555555555", null);
    expect(settings.get(GUILD)).toEqual({ alwaysOn: true, voiceChannelId: "555555555555555555", textChannelId: null });
  });

  test("listAlwaysOn returns only the guilds with 24/7 on", () => {
    const settings = memoryStore();
    settings.setAlwaysOn(GUILD, true, CHANNELS);
    settings.setAlwaysOn(OTHER, true);
    settings.setAlwaysOn(OTHER, false);
    settings.setAlwaysOn("777777777777777777", true);
    expect(settings.listAlwaysOn()).toEqual([
      { guildId: GUILD, ...CHANNELS },
      { guildId: "777777777777777777", voiceChannelId: null, textChannelId: null },
    ]);
  });

  test("remove deletes the guild's row", () => {
    const settings = memoryStore();
    settings.setAlwaysOn(GUILD, true, CHANNELS);
    settings.setAlwaysOn(OTHER, true, CHANNELS);
    settings.remove(GUILD);
    expect(settings.get(GUILD)).toEqual(DEFAULTS);
    expect(settings.get(OTHER)).toEqual({ alwaysOn: true, ...CHANNELS });
  });

  test("keeps settings across reopen", () => {
    tempDir = mkdtempSync(join(tmpdir(), "beatdock-settings-"));
    const path = join(tempDir, "beatdock.sqlite");
    const first = openDatabase(path);
    openGuildSettings(first).setAlwaysOn(GUILD, true, CHANNELS);
    first.close();

    db = openDatabase(path);
    expect(openGuildSettings(db).get(GUILD)).toEqual({ alwaysOn: true, ...CHANNELS });
  });
});
