// Autoplay and /radio from YouTube's native radio (RD mix): autoplay is seeded from the last played track and
// recent history, /radio from one song. Deduplicated, with non-music filtered out. No external services or credentials.
import type { Track, UnresolvedTrack } from "lavalink-client";
import { logger } from "../logger.ts";

type QueueTrack = Track | UnresolvedTrack;

export interface AutoplayPlayer {
  queue: { current: Track | null; previous: readonly Track[]; tracks: readonly QueueTrack[] };
  search(query: { query: string; source?: "ytmsearch" }, requestUser: unknown): Promise<{ tracks: QueueTrack[] }>;
}

const MAX_SEEDS = 3;
const HISTORY_WINDOW = 50;

// Deliberately small to avoid false positives; "live" and "cover" are music.
const NON_MUSIC =
  /\b(reaction|trailer|teaser|interview|podcast|review|tutorial|gameplay|highlights?|behind\s+the\s+scenes|full\s+(?:movie|album|concert))\b/i;
const TOPIC_AUTHOR = /-\s*topic\s*$/i;

// Trailing, unbracketed version qualifiers that mark the same recording across re-uploads.
const TRAILING_QUALIFIER =
  /[\s\-_]+(official\s*(music\s*)?video|official\s*(music\s*)?audio|official\s*music\s*video|lyric\s*video|lyrics?|visualizer|audio|video|hd|hq|4k|remaster(?:ed)?(?:\s*\d{4})?|live|acoustic|unplugged|sped\s*up|slowed(?:\s*\+?\s*reverb)?|reverb|nightcore|8d(?:\s*audio)?|bass\s*boost(?:ed)?)\s*$/i;

export function normalizeString(text = ""): string {
  let s = text
    .toLowerCase()
    .replace(/\b(feat|ft|featuring|prod)\b\.?.*$/i, "")
    .replace(/\[[^\]]*\]/g, "")
    .replace(/\([^)]*\)/g, "")
    .replace(/\s*-\s*topic\s*$/i, "")
    .replace(/vevo\s*$/i, "");
  let previous;
  do {
    previous = s;
    s = s.replace(TRAILING_QUALIFIER, "");
  } while (s !== previous);
  return s.replace(/[^\w\s]/g, "").replace(/\s+/g, " ").trim();
}

function isYouTubeSource(track: QueueTrack): boolean {
  const source = track.info.sourceName;
  return source === "youtube" || source === "youtubemusic";
}

// lavalink-client keeps queue.previous newest-first.
function recentHistory(player: AutoplayPlayer): Track[] {
  return player.queue.previous.slice(0, HISTORY_WINDOW);
}

export function recentIdentifiers(player: AutoplayPlayer): Set<string | undefined> {
  const ids = new Set<string | undefined>();
  if (player.queue.current) ids.add(player.queue.current.info.identifier);
  for (const t of recentHistory(player)) ids.add(t.info.identifier);
  for (const t of player.queue.tracks) ids.add(t.info.identifier);
  return ids;
}

function sameTitle(a: string, b: string): boolean {
  if (a === b) return true;
  return a.length > 10 && b.length > 10 && (a.includes(b) || b.includes(a));
}

// Three layers: exact id, ISRC (same recording across uploads), normalised title.
function isDuplicate(track: QueueTrack, recentIds: Set<string | undefined>, history: QueueTrack[]): boolean {
  if (recentIds.has(track.info.identifier)) return true;
  const isrc = track.info.isrc;
  if (isrc && history.some((h) => h.info.isrc === isrc)) return true;
  const normalized = normalizeString(track.info.title);
  if (!normalized) return false;
  return history.some((h) => sameTitle(normalized, normalizeString(h.info.title)));
}

function looksLikeNonMusic(track: QueueTrack): boolean {
  return track.info.isStream === true || NON_MUSIC.test(track.info.title);
}

// Songs beat plain videos, so the music-video copy is the one dropped on collapse or overflow.
function isSongLike(track: QueueTrack): boolean {
  const info = track.info;
  return Boolean(info.isrc) || info.sourceName === "youtubemusic" || TOPIC_AUTHOR.test(info.author ?? "");
}

function buildSeeds(lastPlayed: Track, history: readonly Track[]): Track[] {
  const seeds: Track[] = [];
  const seen = new Set<string>();
  for (const t of [lastPlayed, ...history]) {
    const id = t.info.identifier;
    if (!id || !isYouTubeSource(t) || seen.has(id)) continue;
    seen.add(id);
    seeds.push(t);
    if (seeds.length >= MAX_SEEDS) break;
  }
  return seeds;
}

async function trySearch(player: AutoplayPlayer, query: Parameters<AutoplayPlayer["search"]>[0]): Promise<QueueTrack[]> {
  try {
    return (await player.search(query, undefined)).tracks;
  } catch {
    return [];
  }
}

function fetchMix(player: AutoplayPlayer, videoId: string): Promise<QueueTrack[]> {
  return trySearch(player, { query: `https://www.youtube.com/watch?v=${videoId}&list=RD${videoId}` });
}

interface Batch {
  seen: Set<string | undefined>;
  history: QueueTrack[];
  collected: QueueTrack[];
  nonMusic: QueueTrack[];
}

function collect(batch: Batch, tracks: QueueTrack[], target: number): void {
  const ordered = [...tracks].sort((a, b) => Number(isSongLike(b)) - Number(isSongLike(a)));
  for (const track of ordered) {
    if (batch.collected.length >= target) return;
    if (isDuplicate(track, batch.seen, batch.history)) continue;
    batch.seen.add(track.info.identifier);
    batch.history.push(track);
    (looksLikeNonMusic(track) ? batch.nonMusic : batch.collected).push(track);
  }
}

// Up to `target` unique tracks from the seeds' mixes, or [] when there is nothing usable.
async function collectMixes(player: AutoplayPlayer, last: Track, seeds: readonly QueueTrack[], target: number): Promise<QueueTrack[]> {
  const seen = recentIdentifiers(player);
  for (const track of [last, ...seeds]) seen.add(track.info.identifier);
  // Same-song variants with a different identifier must still match the current, queued and just-finished tracks.
  const current = player.queue.current ? [player.queue.current] : [];
  const batch: Batch = { seen, history: [...current, ...recentHistory(player), ...player.queue.tracks, last, ...seeds], collected: [], nonMusic: [] };

  for (const { info } of seeds) {
    if (batch.collected.length >= target) break;
    if (info.identifier) collect(batch, await fetchMix(player, info.identifier), target);
  }

  const result = (batch.collected.length ? batch.collected : batch.nonMusic).slice(0, target);
  logger.debug(`Autoplay: ${result.length} track(s) from ${seeds.length} seed(s)`);
  // Object.assign because lavalink-client types userData without booleans; Lavalink stores any JSON.
  for (const track of result) track.userData = Object.assign({}, track.userData, { autoplay: true });
  return result;
}

export function findAutoplayTracks(player: AutoplayPlayer, lastPlayed: Track, target: number): Promise<QueueTrack[]> {
  return collectMixes(player, lastPlayed, buildSeeds(lastPlayed, recentHistory(player)), target);
}

// The mix of one song. Only YouTube has mixes, so a song from elsewhere uses its YouTube counterpart.
export async function findRadioTracks(player: AutoplayPlayer, song: Track, target: number): Promise<QueueTrack[]> {
  if (isYouTubeSource(song)) return collectMixes(player, song, [song], target);
  // Without ":" and "/" a title can never be taken for a link, which Lavalink would open.
  const query = `${song.info.author} ${song.info.title}`.replace(/[:/]+/g, " ").trim();
  const [counterpart] = await trySearch(player, { query, source: "ytmsearch" });
  return counterpart ? collectMixes(player, song, [counterpart], target) : [];
}
