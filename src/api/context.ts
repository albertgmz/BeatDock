import type { ClientUser } from "discord.js";
import type { BotContext } from "../discord/context.ts";
import type { PlayerMessages } from "../discord/playerMessage.ts";
import type { HistoryStore } from "../history/store.ts";
import type { Lavalink } from "../lavalink/manager.ts";
import type { PotRefresher } from "../lavalink/potRefresher.ts";
import type { GuildSettingsStore } from "../settings/store.ts";

// What the API reads from the bot.
export type ApiContext = Pick<BotContext, "state" | "lifecycle"> & {
  config: Pick<BotContext["config"], "token" | "defaultLanguage" | "lavalink" | "publicNodeHostAllowlist">;
  lavalink: Pick<Lavalink, "manager" | "isAvailable">;
  history: Pick<HistoryStore, "list">;
  settings: Pick<GuildSettingsStore, "get">;
  potRefresher: Pick<PotRefresher, "status">;
  playerMessages: Pick<PlayerMessages, "has" | "update">;
  client: {
    guilds: { cache: ReadonlyMap<string, { id: string; name: string }> };
    user: Pick<ClientUser, "id"> | null;
    uptime: number | null;
    ws: { ping: number };
  };
};
