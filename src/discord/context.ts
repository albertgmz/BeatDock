import type { Client } from "discord.js";
import type { Config } from "../config.ts";
import type { HistoryStore } from "../history/store.ts";
import type { Lavalink } from "../lavalink/manager.ts";
import type { PotRefresher } from "../lavalink/potRefresher.ts";
import type { FailureTracker } from "../player/failures.ts";
import type { PlayerLifecycle } from "../player/lifecycle.ts";
import type { PlayerState } from "../player/state.ts";
import type { GuildSettingsStore } from "../settings/store.ts";
import type { PlayerMessages } from "./playerMessage.ts";
import { type Translate, translator } from "./text.ts";

// Created once at startup and passed explicitly to every command, component handler and event.
export interface BotContext {
  client: Client;
  config: Config;
  lavalink: Lavalink;
  state: PlayerState;
  lifecycle: PlayerLifecycle;
  failures: FailureTracker;
  // Bound to config.defaultLanguage; string args are markdown-escaped.
  t: Translate;
  playerMessages: PlayerMessages;
  history: HistoryStore;
  settings: GuildSettingsStore;
  potRefresher: PotRefresher;
}

export function createBotContext(parts: Omit<BotContext, "t">): BotContext {
  return { ...parts, t: translator(parts.config.defaultLanguage) };
}
