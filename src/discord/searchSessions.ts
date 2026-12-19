// /search results waiting for the user to page through them or pick a track.
import type { Track } from "lavalink-client";
import { type Page, paginate } from "../player/actions.ts";

export const SEARCH_SESSION_MAX_AGE_MS = 30 * 60 * 1000;
const TRACKS_PER_PAGE = 5;

export interface SearchSession {
  id: string;
  userId: string;
  guildId: string;
  query: string;
  tracks: Track[];
  // Where /search ran: the player joins and posts there if the user picks a track.
  voiceChannelId: string;
  textChannelId: string;
  currentPage: number;
  createdAt: number;
}

export type NewSearchSession = Omit<SearchSession, "id" | "currentPage" | "createdAt">;

export class SearchSessions {
  readonly #sessions = new Map<string, SearchSession>();

  constructor(private readonly now: () => number = Date.now) {}

  get size(): number {
    return this.#sessions.size;
  }

  create(data: NewSearchSession): SearchSession {
    this.#dropExpired();
    const session: SearchSession = { ...data, id: crypto.randomUUID(), currentPage: 1, createdAt: this.now() };
    this.#sessions.set(session.id, session);
    return session;
  }

  get(id: string): SearchSession | undefined {
    const session = this.#sessions.get(id);
    if (!session || !this.#isExpired(session)) return session;
    this.#sessions.delete(id);
    return undefined;
  }

  delete(id: string): void {
    this.#sessions.delete(id);
  }

  clearGuild(guildId: string): void {
    for (const session of this.#sessions.values()) {
      if (session.guildId === guildId) this.#sessions.delete(session.id);
    }
  }

  #isExpired(session: SearchSession): boolean {
    return this.now() - session.createdAt > SEARCH_SESSION_MAX_AGE_MS;
  }

  // Abandoned searches would otherwise pile up for the life of the process.
  #dropExpired(): void {
    for (const session of this.#sessions.values()) {
      if (this.#isExpired(session)) this.#sessions.delete(session.id);
    }
  }
}

// Moves the session by `delta` pages, kept inside the first and last page.
export function searchPage(session: SearchSession, delta = 0): Page<Track> {
  const page = paginate(session.tracks, session.currentPage + delta, TRACKS_PER_PAGE);
  session.currentPage = page.currentPage;
  return page;
}

export const searchSessions = new SearchSessions();
