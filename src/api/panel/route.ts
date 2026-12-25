// The address keeps the view and the server, as in #room/123, so a reload and Back return to them.
// "totals" are the statistics of every server together.
export type ViewName = "home" | "room" | "queue" | "stats" | "totals" | "history";

export interface Route {
  view: ViewName;
  guildId: string | null;
}

// "live" is the address Home had before.
const VIEWS: Record<string, ViewName> = { home: "home", live: "home", room: "room", queue: "queue", stats: "stats", totals: "totals", history: "history" };

export function parseRoute(hash: string): Route | null {
  if (hash === "") return { view: "home", guildId: null };
  const [, name = "", guildId = null] = /^#([a-z]+)(?:\/(\d+))?$/.exec(hash) ?? [];
  const view = Object.hasOwn(VIEWS, name) ? VIEWS[name] : undefined;
  return view ? { view, guildId } : null;
}

export function formatRoute({ view, guildId }: Route): string {
  return guildId === null ? `#${view}` : `#${view}/${guildId}`;
}

// Where a server opens from the current view: the same one, unless it is about every server.
export function viewForServer(view: ViewName): ViewName {
  if (view === "home") return "room";
  return view === "totals" ? "stats" : view;
}
