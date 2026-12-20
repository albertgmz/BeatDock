// Per-guild settings: 24/7 mode and the channels it rejoins after a restart.
import type { Database } from "bun:sqlite";

// A type, not an interface: bun:sqlite binds only index-signature objects.
export type AlwaysOnChannels = {
  voiceChannelId: string | null;
  textChannelId: string | null;
};

export type GuildSettings = AlwaysOnChannels & { alwaysOn: boolean };

export interface GuildSettingsStore {
  get(guildId: string): GuildSettings;
  // Turning it off clears the channels.
  setAlwaysOn(guildId: string, on: boolean, channels?: AlwaysOnChannels): void;
  setChannels(guildId: string, voiceChannelId: string, textChannelId: string | null): void;
  listAlwaysOn(): (AlwaysOnChannels & { guildId: string })[];
  remove(guildId: string): void;
}

type Row = { alwaysOn: number; voiceChannelId: string | null; textChannelId: string | null };
type Write = { guildId: string } & Row;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS guild_settings (
  guild_id TEXT PRIMARY KEY,
  always_on INTEGER NOT NULL,
  voice_channel_id TEXT,
  text_channel_id TEXT
);
`;

const DEFAULTS: GuildSettings = { alwaysOn: false, voiceChannelId: null, textChannelId: null };
const NO_CHANNELS: AlwaysOnChannels = { voiceChannelId: null, textChannelId: null };

export function openGuildSettings(db: Database): GuildSettingsStore {
  db.run(SCHEMA);

  const select = db.query<Row, [{ guildId: string }]>(
    `SELECT always_on AS alwaysOn, voice_channel_id AS voiceChannelId, text_channel_id AS textChannelId
     FROM guild_settings WHERE guild_id = $guildId`,
  );
  const upsert = db.query<void, [Write]>(
    `INSERT INTO guild_settings (guild_id, always_on, voice_channel_id, text_channel_id)
     VALUES ($guildId, $alwaysOn, $voiceChannelId, $textChannelId)
     ON CONFLICT (guild_id) DO UPDATE SET
       always_on = excluded.always_on, voice_channel_id = excluded.voice_channel_id, text_channel_id = excluded.text_channel_id`,
  );
  const updateChannels = db.query<void, [{ guildId: string } & AlwaysOnChannels]>(
    "UPDATE guild_settings SET voice_channel_id = $voiceChannelId, text_channel_id = $textChannelId WHERE guild_id = $guildId",
  );
  const selectAlwaysOn = db.query<AlwaysOnChannels & { guildId: string }, []>(
    `SELECT guild_id AS guildId, voice_channel_id AS voiceChannelId, text_channel_id AS textChannelId
     FROM guild_settings WHERE always_on = 1 ORDER BY guild_id`,
  );
  const remove = db.query<void, [{ guildId: string }]>("DELETE FROM guild_settings WHERE guild_id = $guildId");

  return {
    get: (guildId) => {
      const row = select.get({ guildId });
      return row ? { ...row, alwaysOn: row.alwaysOn === 1 } : { ...DEFAULTS };
    },
    setAlwaysOn: (guildId, on, channels = NO_CHANNELS) => {
      upsert.run({ guildId, alwaysOn: on ? 1 : 0, ...(on ? channels : NO_CHANNELS) });
    },
    setChannels: (guildId, voiceChannelId, textChannelId) => {
      updateChannels.run({ guildId, voiceChannelId, textChannelId });
    },
    listAlwaysOn: () => selectAlwaysOn.all(),
    remove: (guildId) => {
      remove.run({ guildId });
    },
  };
}
