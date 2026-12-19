import type { Client } from "discord.js";
import type { Lavalink } from "../lavalink/manager.ts";
import { logger } from "../logger.ts";
import type { BotContext } from "./context.ts";
import type { PlayerMessages } from "./playerMessage.ts";
import { updatePresence } from "./presence.ts";
import { searchSessions } from "./searchSessions.ts";

export type TeardownContext = Pick<BotContext, "lifecycle" | "state" | "t"> & {
  client: Pick<Client, "user">;
  lavalink: Pick<Lavalink, "manager">;
  playerMessages: Pick<PlayerMessages, "delete">;
};

// Ends playback in a guild for good: the bot left voice, the channel emptied, or the bot was removed.
export function teardownGuild(ctx: TeardownContext, guildId: string): void {
  ctx.lifecycle.clearGuild(guildId);
  ctx.lavalink.manager
    .getPlayer(guildId)
    ?.destroy()
    .catch((error: unknown) => logger.debug("Failed to destroy player:", error instanceof Error ? error.message : error));
  void ctx.playerMessages.delete(guildId);
  ctx.state.forgetGuild(guildId);
  // A pick from an old /search would otherwise rejoin voice.
  searchSessions.clearGuild(guildId);
  updatePresence(ctx.client.user, ctx.t, ctx.state.activeCount);
}
