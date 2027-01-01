import type { ChatInputCommandInteraction } from "discord.js";
import type { BotContext } from "../discord/context.ts";
import { extrasCommands } from "./extras.ts";
import { playCommands } from "./play.ts";
import { playbackCommands } from "./playback.ts";
import { queueEditCommands } from "./queueEdit.ts";

export interface Command {
  data: { name: string; toJSON(): unknown };
  execute(interaction: ChatInputCommandInteraction, ctx: BotContext): Promise<void>;
}

export const commands: readonly Command[] = [...playbackCommands, ...playCommands, ...queueEditCommands, ...extrasCommands];
