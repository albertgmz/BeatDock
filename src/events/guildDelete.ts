import { type TeardownContext, teardownGuild } from "../discord/teardown.ts";
import type { HistoryStore } from "../history/store.ts";
import type { GuildSettingsStore } from "../settings/store.ts";
import { defineEvent } from "./define.ts";
import { clearEmptyChannelTimer } from "./voiceStateUpdate.ts";

export function leaveGuild(
  ctx: TeardownContext & { settings: Pick<GuildSettingsStore, "remove">; history: Pick<HistoryStore, "remove"> },
  guildId: string,
): void {
  teardownGuild(ctx, guildId);
  clearEmptyChannelTimer(guildId);
  ctx.settings.remove(guildId);
  ctx.history.remove(guildId);
}

export const guildDelete = defineEvent({
  name: "guildDelete",
  execute(ctx, guild) {
    leaveGuild(ctx, guild.id);
  },
});
