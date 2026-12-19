import { searchSessions } from "../discord/searchSessions.ts";
import { teardownGuild } from "../discord/teardown.ts";
import { defineEvent } from "./define.ts";
import { clearEmptyChannelTimer } from "./voiceStateUpdate.ts";

export const guildDelete = defineEvent({
  name: "guildDelete",
  execute(ctx, guild) {
    teardownGuild(ctx, guild.id);
    searchSessions.clearGuild(guild.id);
    clearEmptyChannelTimer(guild.id);
  },
});
