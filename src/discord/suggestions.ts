// Song suggestions while someone types /play. Discord asks on every pause in typing, so most of those questions are
// answered without a search: YouTube slows down or blocks servers that search too much, and then nothing plays.
import type { HistoryStore } from "../history/store.ts";
import { normalizePlaybackQuery } from "../guards/query.ts";
import type { Lavalink } from "../lavalink/manager.ts";
import { logger } from "../logger.ts";
import { hasSourcePrefix } from "./guildPlayer.ts";
import { isAllowed, type PermissionSubject } from "./guards.ts";
import { formatDuration, truncateText } from "./text.ts";

const MAX_SUGGESTIONS = 5;
const MIN_LENGTH = 3;
const MAX_LENGTH = 100;
// Only the last text of someone still typing is searched.
const TYPING_PAUSE_MS = 400;
// Discord waits 3 seconds in all.
const SEARCH_TIMEOUT_MS = 2000;
const MINUTE_MS = 60_000;
const SEARCHES_PER_MINUTE = 20;
const SEARCHES_PER_PERSON = 8;
const SEARCHES_AT_ONCE = 2;
// After a search that failed, which may be YouTube asking to slow down.
const REST_MS = 2 * MINUTE_MS;
const CACHE_MS = 30 * MINUTE_MS;
const MAX_CACHED = 500;
// What Discord allows for the text and the value of a suggestion, and how much history is looked through.
const CHOICE_LENGTH = 100;
const HISTORY_LOOKBACK = 200;

export interface Song {
  title: string;
  author: string;
  uri: string;
  durationMs: number;
}

type Search = (query: string) => Promise<Song[]>;

const suggestionKey = (text: string): string => text.trim().replace(/\s+/g, " ").toLowerCase();

export class SongSuggestions {
  readonly #cache = new Map<string, { at: number; songs: Song[] }>();
  readonly #running = new Map<string, Promise<Song[]>>();
  // The last question of each person who is typing.
  readonly #asked = new Map<string, symbol>();
  #recent: { at: number; userId: string }[] = [];
  #restUntil = 0;

  constructor(
    private readonly now: () => number = Date.now,
    private readonly pauseMs = TYPING_PAUSE_MS,
    private readonly timeoutMs = SEARCH_TIMEOUT_MS,
  ) {}

  // Undefined when the person typed on, so nobody waits for this answer. A failed search finds nothing.
  async find(userId: string, text: string, search: Search): Promise<Song[] | undefined> {
    const key = suggestionKey(text);
    const question = Symbol(key);
    this.#asked.set(userId, question);
    try {
      const known = this.#cached(key);
      if (known) return known;
      await Bun.sleep(this.pauseMs);
      if (this.#asked.get(userId) !== question) return undefined;
      return await this.#answer(userId, key, search);
    } finally {
      if (this.#asked.get(userId) === question) this.#asked.delete(userId);
    }
  }

  async #answer(userId: string, key: string, search: Search): Promise<Song[]> {
    // Someone else may have asked the same during the pause.
    const known = this.#cached(key);
    if (known) return known;
    const found = this.#running.get(key) ?? (this.#maySearch(userId) ? this.#search(userId, key, search) : undefined);
    const songs = found && (await Promise.race([found, Bun.sleep(this.timeoutMs)]));
    return songs ?? [];
  }

  #cached(key: string): Song[] | undefined {
    const entry = this.#cache.get(key);
    return entry && this.now() - entry.at < CACHE_MS ? entry.songs : undefined;
  }

  #maySearch(userId: string): boolean {
    const now = this.now();
    this.#recent = this.#recent.filter(({ at }) => now - at < MINUTE_MS);
    if (now < this.#restUntil || this.#running.size >= SEARCHES_AT_ONCE || this.#recent.length >= SEARCHES_PER_MINUTE) return false;
    return this.#recent.filter((entry) => entry.userId === userId).length < SEARCHES_PER_PERSON;
  }

  // Goes on after the time is up: the answer is then ready for the next letter.
  #search(userId: string, key: string, search: Search): Promise<Song[]> {
    this.#recent.push({ at: this.now(), userId });
    const work = search(key)
      .then((songs) => {
        if (this.#cache.size >= MAX_CACHED) this.#cache.delete(this.#cache.keys().next().value ?? "");
        this.#cache.set(key, { at: this.now(), songs });
        return songs;
      })
      .catch((error: unknown) => {
        this.#restUntil = this.now() + REST_MS;
        logger.debug(`Song suggestions pause for ${REST_MS / MINUTE_MS} minutes:`, error);
        return [];
      })
      .finally(() => this.#running.delete(key));
    this.#running.set(key, work);
    return work;
  }
}

// Suggestions show no markdown, so the text stays as it is.
export function toChoice({ title, author, uri, durationMs }: Song): { name: string; value: string } {
  const details = ` - ${truncateText(author, 30)}${durationMs > 0 ? ` (${formatDuration(durationMs)})` : ""}`;
  return { name: `${truncateText(title, CHOICE_LENGTH - details.length)}${details}`, value: uri };
}

export interface SuggestRequest extends PermissionSubject {
  guildId: string | null;
  user: { id: string };
  options: { getFocused(): string };
  respond(choices: { name: string; value: string }[]): Promise<unknown>;
}

export interface SuggestContext {
  config: { allowedRoles: readonly string[] };
  history: Pick<HistoryStore, "list">;
  lavalink: Pick<Lavalink, "manager" | "isAvailable">;
}

// The default platform only, without searchTracks' fallbacks: they would triple the searches.
function searchWith({ manager }: SuggestContext["lavalink"], requester: { id: string }): Search {
  return async (query) => {
    const node = manager.nodeManager.leastUsedNodes()[0];
    if (!node) throw new Error("no Lavalink node is connected");
    const { loadType, tracks } = await node.search({ query }, requester);
    if (loadType === "error") throw new Error("the search failed");
    return tracks.map(({ info }) => ({ title: info.title, author: info.author, uri: info.uri, durationMs: info.isStream ? 0 : info.duration }));
  };
}

// What this server played before; costs nothing to look up.
function playedHere(history: SuggestContext["history"], guildId: string, key: string): Song[] {
  const words = key.split(" ");
  return history.list(guildId, { limit: HISTORY_LOOKBACK, offset: 0 }).flatMap(({ title, author, uri, durationMs }) => {
    const name = `${title} ${author}`.toLowerCase();
    return uri && words.every((word) => name.includes(word)) ? [{ title, author, uri, durationMs }] : [];
  });
}

// A link too long for Discord cannot be offered: cut, it would lead somewhere else.
function choices(songs: readonly Song[]): { name: string; value: string }[] {
  const offered = songs.filter(({ title, uri }) => title && uri && uri.length <= CHOICE_LENGTH);
  return [...new Map(offered.map((song) => [song.uri, song])).values()].slice(0, MAX_SUGGESTIONS).map(toChoice);
}

// Links and chosen sources are taken as written, and a letter or two is not worth a search.
function isSongName(text: string): boolean {
  if (text.length < MIN_LENGTH || text.length > MAX_LENGTH || hasSourcePrefix(text)) return false;
  return !normalizePlaybackQuery(text).includes("://") && !/^www\./i.test(text);
}

const shared = new SongSuggestions();

async function suggestionsFor(interaction: SuggestRequest, ctx: SuggestContext, source: SongSuggestions): Promise<{ name: string; value: string }[]> {
  const { guildId, user } = interaction;
  const text = interaction.options.getFocused().trim();
  if (!guildId || !isAllowed(interaction, ctx.config.allowedRoles) || !isSongName(text)) return [];
  const found = ctx.lavalink.isAvailable() ? await source.find(user.id, text, searchWith(ctx.lavalink, user)) : [];
  if (!found) return [];
  const played = playedHere(ctx.history, guildId, suggestionKey(text));
  // Two of the server's own first, then the search, then the rest of the history.
  return choices([...played.slice(0, 2), ...found, ...played]);
}

export async function suggestSongs(interaction: SuggestRequest, ctx: SuggestContext, source = shared): Promise<void> {
  let songs: { name: string; value: string }[] = [];
  try {
    songs = await suggestionsFor(interaction, ctx, source);
  } catch (error) {
    logger.debug("Could not suggest songs:", error);
  }
  await interaction.respond(songs);
}
