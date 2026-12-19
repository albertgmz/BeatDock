import { logger } from "../logger.ts";
import type { BotContext } from "./context.ts";
import { updatePresence } from "./presence.ts";

// Ends playback in a guild for good: the bot left voice, the channel emptied, or the bot was removed.
export function teardownGuild(ctx: BotContext, guildId: string): void {
  ctx.lifecycle.clearGuild(guildId);
  ctx.lavalink.manager
    .getPlayer(guildId)
    ?.destroy()
    .catch((error: unknown) => logger.debug("Failed to destroy player:", error instanceof Error ? error.message : error));
  void ctx.playerMessages.delete(guildId);
  ctx.state.forgetGuild(guildId);
  updatePresence(ctx.client.user, ctx.t, ctx.state.activeCount);
}
