// Totals and top lists over the playback history.
import type { Database } from "bun:sqlite";

const TOP = 5;

export interface PlayStats {
  plays: number;
  // The length of the tracks, not the time somebody listened.
  durationMs: number;
  tracks: { title: string; author: string; uri: string | null; plays: number }[];
  artists: { author: string; plays: number }[];
  // Empty for all guilds together.
  requesters: { id: string; plays: number }[];
  sources: { source: string; plays: number }[];
  // One entry per hour with plays, in epoch ms, oldest first.
  hours: { start: number; plays: number }[];
}

type Params = { since: number; guildId: string; botId: string };

// `scope` is the SQL condition that picks the plays to count.
function statsQuery(db: Database, scope: string): (params: Params) => PlayStats {
  const plays = `FROM played_tracks WHERE played_at >= $since AND ${scope}`;
  const top = `ORDER BY plays DESC, MAX(id) DESC LIMIT ${TOP}`;
  const totals = db.query<{ plays: number; durationMs: number }, [Params]>(
    `SELECT COUNT(*) AS plays, COALESCE(SUM(duration_ms), 0) AS durationMs ${plays}`,
  );
  const tracks = db.query<PlayStats["tracks"][number], [Params]>(
    `SELECT MAX(title) AS title, MAX(author) AS author, uri, COUNT(*) AS plays ${plays}
     GROUP BY uri, CASE WHEN uri IS NULL THEN title END, CASE WHEN uri IS NULL THEN author END ${top}`,
  );
  const artists = db.query<PlayStats["artists"][number], [Params]>(`SELECT author, COUNT(*) AS plays ${plays} GROUP BY author ${top}`);
  const requesters = db.query<PlayStats["requesters"][number], [Params]>(
    `SELECT requester_id AS id, COUNT(*) AS plays ${plays} AND requester_id IS NOT NULL AND requester_id <> $botId GROUP BY requester_id ${top}`,
  );
  const sources = db.query<PlayStats["sources"][number], [Params]>(
    `SELECT source, COUNT(*) AS plays ${plays} AND source IS NOT NULL GROUP BY source ${top}`,
  );
  const hours = db.query<PlayStats["hours"][number], [Params]>(
    `SELECT played_at / 3600000 * 3600000 AS start, COUNT(*) AS plays ${plays} GROUP BY start ORDER BY start`,
  );
  return (params) => ({
    ...(totals.get(params) ?? { plays: 0, durationMs: 0 }),
    tracks: tracks.all(params),
    artists: artists.all(params),
    requesters: params.guildId === "" ? [] : requesters.all(params),
    sources: sources.all(params),
    hours: hours.all(params),
  });
}

export function openStats(db: Database): (since: number, guildId?: string, botId?: string) => PlayStats {
  const ofGuild = statsQuery(db, "guild_id = $guildId");
  const ofAll = statsQuery(db, "TRUE");
  return (since, guildId = "", botId = "") => (guildId === "" ? ofAll : ofGuild)({ since, guildId, botId });
}
