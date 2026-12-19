// What playback commands and the player/queue components share: their context, interaction view and reply text.
import type { InteractionReplyOptions } from "discord.js";
import type { Player } from "lavalink-client";
import type { BotContext } from "../discord/context.ts";
import type { Repliable } from "../discord/guards.ts";
import type { Translate } from "../discord/text.ts";
import type { MessageKey } from "../i18n.ts";
import type { Lavalink } from "../lavalink/manager.ts";
import type { ActionContext, ActionResult, Args } from "../player/actions.ts";

export type PlaybackContext = Pick<BotContext, "t" | "state" | "lifecycle"> & {
  lavalink: Pick<Lavalink, "manager" | "isAvailable">;
};

// What these commands and the player/queue components read from an interaction.
export interface PlaybackView extends Repliable {
  guildId: string | null;
  reply(options: InteractionReplyOptions): Promise<unknown>;
}

export type PlayerAction = (player: Player, ctx: ActionContext) => Promise<ActionResult>;

export function resultText(t: Translate, result: { key: MessageKey; args?: Args }): string {
  return t(result.key, ...(result.args ?? []));
}

