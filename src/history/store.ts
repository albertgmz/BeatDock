// Playback history: every track a guild started, newest first, capped per guild.
import type { Database } from "bun:sqlite";
import type { Track } from "lavalink-client";
import { requesterId } from "../discord/playerMessage.ts";
import { openStats, type PlayStats } from "./stats.ts";

// What /history, the panel and the API list.
export const HISTORY_LIMIT = 50;
// What is kept per server, for the statistics.
const KEPT_TRACKS = 5000;

export interface PlayedTrack {
  guildId: string;
  title: string;
  author: string;
  uri: string | null;
  source: string | null;
  // 0 for streams.
  durationMs: number;
  // Null for autoplay picks and tracks without a Discord requester.
  requesterId: string | null;
  autoplay: boolean;
  playedAt: number;
}

export interface HistoryStore {
  record(entry: PlayedTrack): void;
  list(guildId: string, page: { limit: number; offset: number }): PlayedTrack[];
  count(guildId: string): number;
  // The plays since that moment, of one guild or of all of them. The bot asks for what the API queues: it is not a requester.
  stats(since: number, guildId?: string, botId?: string): PlayStats;
  // The bot left the guild: its requesters' IDs go with it.
  remove(guildId: string): void;
}

// A type, not an interface: bun:sqlite binds only index-signature objects.
type Row = {
  guildId: string;
  title: string;
  author: string;
  uri: string | null;
  source: string | null;
  durationMs: number;
  requesterId: string | null;
  autoplay: number;
  playedAt: number;
};

const SCHEMA = `
CREATE TABLE IF NOT EXISTS played_tracks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id TEXT NOT NULL,
  title TEXT NOT NULL,
  author TEXT NOT NULL,
  uri TEXT,
  source TEXT,
  duration_ms INTEGER NOT NULL,
  requester_id TEXT,
  autoplay INTEGER NOT NULL,
  played_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS played_tracks_guild ON played_tracks (guild_id, id);
`;

export function playedEntry(guildId: string, track: Track, playedAt = Date.now()): PlayedTrack {
  const { info } = track;
  const autoplay = Boolean(track.userData?.autoplay);
  return {
    guildId,
    title: info.title,
    author: info.author,
    uri: info.uri || null,
    source: info.sourceName || null,
    durationMs: info.isStream ? 0 : info.duration,
    requesterId: autoplay ? null : (requesterId(track.requester) ?? null),
    autoplay,
    playedAt,
  };
}

function fromRow({ autoplay, ...row }: Row): PlayedTrack {
  return { ...row, autoplay: autoplay === 1 };
}

export function openHistoryStore(db: Database, limit = KEPT_TRACKS): HistoryStore {
  db.run(SCHEMA);

  const insert = db.query<void, [Row]>(
    `INSERT INTO played_tracks (guild_id, title, author, uri, source, duration_ms, requester_id, autoplay, played_at)
     VALUES ($guildId, $title, $author, $uri, $source, $durationMs, $requesterId, $autoplay, $playedAt)`,
  );
  const prune = db.query<void, [{ guildId: string; limit: number }]>(
    `DELETE FROM played_tracks WHERE guild_id = $guildId AND id <=
       (SELECT id FROM played_tracks WHERE guild_id = $guildId ORDER BY id DESC LIMIT 1 OFFSET $limit)`,
  );
  const select = db.query<Row, [{ guildId: string; limit: number; offset: number }]>(
    `SELECT guild_id AS guildId, title, author, uri, source, duration_ms AS durationMs, requester_id AS requesterId,
            autoplay, played_at AS playedAt
     FROM played_tracks WHERE guild_id = $guildId ORDER BY id DESC LIMIT $limit OFFSET $offset`,
  );
  const removeGuild = db.query<void, [{ guildId: string }]>("DELETE FROM played_tracks WHERE guild_id = $guildId");
  const total = db.query<{ total: number }, [{ guildId: string }]>("SELECT COUNT(*) AS total FROM played_tracks WHERE guild_id = $guildId");

  const record = db.transaction((entry: PlayedTrack) => {
    insert.run({ ...entry, autoplay: entry.autoplay ? 1 : 0 });
    prune.run({ guildId: entry.guildId, limit });
  });

  return {
    record: (entry) => record(entry),
    list: (guildId, { limit: pageSize, offset }) => select.all({ guildId, limit: pageSize, offset }).map(fromRow),
    count: (guildId) => total.get({ guildId })?.total ?? 0,
    stats: openStats(db),
    remove: (guildId) => void removeGuild.run({ guildId }),
  };
}
