// The voice channels that show a status of the bot, so one left behind by a crash can be cleared after the restart.
import type { Database } from "bun:sqlite";

// A type, not an interface: bun:sqlite binds only index-signature objects.
export type ShownStatus = { guildId: string; channelId: string; status: string };

export interface VoiceStatusRow {
  channelId: string;
  // The last text sent, and the last one Discord took: a crash can leave either on the channel.
  status: string;
  accepted: string | null;
}

export interface VoiceStatusStore {
  add(entry: ShownStatus): void;
  accept(channelId: string, status: string): void;
  guildIds(): string[];
  ofGuild(guildId: string): VoiceStatusRow[];
  remove(channelId: string): void;
  removeGuild(guildId: string): void;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS voice_statuses (
  channel_id TEXT PRIMARY KEY,
  guild_id TEXT NOT NULL,
  status TEXT NOT NULL,
  accepted TEXT
);
`;

export function openVoiceStatuses(db: Database): VoiceStatusStore {
  db.run(SCHEMA);
  const upsert = db.query<void, [ShownStatus]>(
    `INSERT INTO voice_statuses (channel_id, guild_id, status) VALUES ($channelId, $guildId, $status)
     ON CONFLICT (channel_id) DO UPDATE SET status = excluded.status`,
  );
  const accept = db.query<void, [{ channelId: string; status: string }]>("UPDATE voice_statuses SET accepted = $status WHERE channel_id = $channelId");
  const guilds = db.query<{ guildId: string }, []>("SELECT DISTINCT guild_id AS guildId FROM voice_statuses");
  const ofGuild = db.query<VoiceStatusRow, [{ guildId: string }]>(
    "SELECT channel_id AS channelId, status, accepted FROM voice_statuses WHERE guild_id = $guildId",
  );
  const remove = db.query<void, [{ channelId: string }]>("DELETE FROM voice_statuses WHERE channel_id = $channelId");
  const removeGuild = db.query<void, [{ guildId: string }]>("DELETE FROM voice_statuses WHERE guild_id = $guildId");

  return {
    add: (entry) => void upsert.run(entry),
    accept: (channelId, status) => void accept.run({ channelId, status }),
    guildIds: () => guilds.all().map((row) => row.guildId),
    ofGuild: (guildId) => ofGuild.all({ guildId }),
    remove: (channelId) => void remove.run({ channelId }),
    removeGuild: (guildId) => void removeGuild.run({ guildId }),
  };
}
