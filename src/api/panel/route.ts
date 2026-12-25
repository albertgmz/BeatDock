// The address keeps the view and the server, as in #room/123, so a reload and Back return to them.
export type ViewName = "live" | "room" | "queue" | "history";

export interface Route {
  view: ViewName;
  guildId: string | null;
}

const VIEWS: Record<string, ViewName> = { live: "live", room: "room", queue: "queue", history: "history" };

export function parseRoute(hash: string): Route | null {
  if (hash === "") return { view: "live", guildId: null };
  const [, name = "", guildId = null] = /^#([a-z]+)(?:\/(\d+))?$/.exec(hash) ?? [];
  const view = Object.hasOwn(VIEWS, name) ? VIEWS[name] : undefined;
  return view ? { view, guildId } : null;
}

export function formatRoute({ view, guildId }: Route): string {
  return guildId === null ? `#${view}` : `#${view}/${guildId}`;
}
