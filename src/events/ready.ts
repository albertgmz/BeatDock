import { commands } from "../commands/index.ts";
import { joinableVoiceChannel, rejoinAlwaysOn } from "../discord/alwaysOn.ts";
import { deployCommands } from "../discord/deploy.ts";
import { iconStore, loadIcons } from "../discord/icons.ts";
import { inviteUrl } from "../discord/invite.ts";
import { updatePresence } from "../discord/presence.ts";
import type { Lavalink } from "../lavalink/manager.ts";
import { logger } from "../logger.ts";
import { defineEvent } from "./define.ts";

// Lavalink may still be connecting at ready: then run on its first connect, not on every reconnect.
export function whenLavalinkAvailable(lavalink: Pick<Lavalink, "manager" | "isAvailable">, run: () => void): void {
  if (lavalink.isAvailable()) run();
  else lavalink.manager.nodeManager.once("connect", run);
}

export const ready = defineEvent({
  name: "clientReady",
  once: true,
  async execute(ctx, client) {
    logger.info(`Bot ready as ${client.user.tag}`);
    await deployCommands(client.rest, client.user.id, commands, ctx.config.devGuildId);
    void loadIcons(iconStore(client.application));
    await ctx.lavalink.start({ id: client.user.id, username: client.user.username });
    logger.info("Lavalink initialized");
    whenLavalinkAvailable(ctx.lavalink, () => void rejoinAlwaysOn(ctx, (channelId) => joinableVoiceChannel(client, channelId)));
    logger.info(`Invite URL: ${inviteUrl(client.user.id)}`);
    updatePresence(client.user, ctx.t, 0);
  },
});
