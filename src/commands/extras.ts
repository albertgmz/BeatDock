import { aboutCommand } from "./about.ts";
import { filterCommand } from "./filter.ts";
import type { Command } from "./index.ts";
import { inviteCommand } from "./invite.ts";
import { lyricsCommand } from "./lyrics.ts";

export const extrasCommands: readonly Command[] = [filterCommand, lyricsCommand, aboutCommand, inviteCommand];
