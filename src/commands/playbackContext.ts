// What playback commands and the player/queue components share: their context, interaction view and reply text.
import type { InteractionReplyOptions } from "discord.js";
import type { Player } from "lavalink-client";
import type { Config } from "../config.ts";
import type { BotContext } from "../discord/context.ts";
import type { Repliable } from "../discord/guards.ts";
import type { Translate } from "../discord/text.ts";
import type { MessageKey } from "../i18n.ts";
import type { Lavalink } from "../lavalink/manager.ts";
import { type ActionContext, type ActionResult, type Args, stop, stopInVoice } from "../player/actions.ts";
import type { GuildSettingsStore } from "../settings/store.ts";

export type PlaybackContext = Pick<BotContext, "t" | "state" | "lifecycle"> & {
  lavalink: Pick<Lavalink, "manager" | "isAvailable">;
  settings: Pick<GuildSettingsStore, "get">;
  config: Pick<Config, "voteSkip">;
};

// What these commands and the player/queue components read from an interaction.
export interface PlaybackView extends Repliable {
  guildId: string | null;
  reply(options: InteractionReplyOptions): Promise<unknown>;
}

export type PlayerAction = (player: Player, ctx: ActionContext & Pick<PlaybackContext, "settings">) => Promise<ActionResult>;

// /stop and the stop button: a 24/7 guild keeps the bot in voice.
export const stopPlayback: PlayerAction = (player, ctx) => (ctx.settings.get(player.guildId).alwaysOn ? stopInVoice : stop)(player, ctx);

export function resultText(t: Translate, result: { key: MessageKey; args?: Args }): string {
  return t(result.key, ...(result.args ?? []));
}

