import { ActivityType, type ClientUser } from "discord.js";
import type { Translate } from "./text.ts";

export function presenceText(t: Translate, activeCount: number): string | undefined {
  if (activeCount === 0) return undefined;
  return activeCount === 1 ? t("PLAYING_MUSIC_GENERIC") : t("PLAYING_MUSIC_IN_SERVERS", activeCount);
}

export function updatePresence(user: ClientUser | null, t: Translate, activeCount: number): void {
  const text = presenceText(t, activeCount);
  if (!user) return;
  if (text) user.setActivity(text, { type: ActivityType.Listening });
  else user.setActivity();
}
