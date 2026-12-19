import { commands } from "../commands/index.ts";
import { deployCommands } from "../discord/deploy.ts";
import { inviteUrl } from "../discord/invite.ts";
import { updatePresence } from "../discord/presence.ts";
import { logger } from "../logger.ts";
import { defineEvent } from "./define.ts";

export const ready = defineEvent({
  name: "clientReady",
  once: true,
  async execute(ctx, client) {
    logger.info(`Bot ready as ${client.user.tag}`);
    await deployCommands(client.rest, client.user.id, commands, ctx.config.devGuildId);
    await ctx.lavalink.start({ id: client.user.id, username: client.user.username });
    logger.info("Lavalink initialized");
    logger.info(`Invite URL: ${inviteUrl(client.user.id)}`);
    updatePresence(client.user, ctx.t, 0);
  },
});
