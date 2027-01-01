import { aboutCommand } from "./about.ts";
import { alwaysOnCommand } from "./alwaysOn.ts";
import { filterCommand } from "./filter.ts";
import { helpCommand } from "./help.ts";
import { historyCommand } from "./history.ts";
import type { Command } from "./index.ts";
import { inviteCommand } from "./invite.ts";
import { lyricsCommand } from "./lyrics.ts";
import { statusCommand } from "./status.ts";

export const extrasCommands: readonly Command[] = [filterCommand, lyricsCommand, aboutCommand, inviteCommand, historyCommand, statusCommand, alwaysOnCommand, helpCommand];
