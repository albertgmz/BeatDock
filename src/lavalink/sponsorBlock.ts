import type { Player, SponsorBlockSegment } from "lavalink-client";
import { logger } from "../logger.ts";

// Talking inside a music video, for the most part. Intros and outros stay: they are often music.
const CATEGORIES: SponsorBlockSegment[] = ["sponsor", "selfpromo", "interaction", "music_offtopic"];

// The plugin reads the categories when a track starts and forgets them with the session. Never rejects.
export async function skipSponsors(player: Player): Promise<void> {
  try {
    await player.setSponsorBlock(CATEGORIES);
  } catch (error) {
    logger.warn(`SponsorBlock is off for guild ${player.guildId}: ${error instanceof Error ? error.message : String(error)}`);
  }
}
