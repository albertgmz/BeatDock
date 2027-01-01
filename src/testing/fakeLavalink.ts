import type { Server, ServerWebSocket } from "bun";

export interface FakeTrackInfo {
  identifier: string;
  isSeekable: boolean;
  author: string;
  length: number;
  isStream: boolean;
  position: number;
  title: string;
  uri: string;
  artworkUrl: string | null;
  isrc: string | null;
  sourceName: string;
}

export interface FakeTrack {
  encoded: string;
  info: FakeTrackInfo;
  pluginInfo: Record<string, unknown>;
  userData: Record<string, unknown>;
}

export interface FakePlayer {
  guildId: string;
  track: FakeTrack | null;
  volume: number;
  paused: boolean;
  state: { time: number; position: number; connected: boolean; ping: number };
  voice: { token: string; endpoint: string; sessionId: string };
  filters: Record<string, unknown>;
}

export interface RecordedRequest {
  method: string;
  path: string;
  query: URLSearchParams;
  headers: Headers;
  body: unknown;
}

export interface FakeLavalinkOptions {
  port?: number;
  password?: string;
  sessionId?: string;
  tracks?: FakeTrack[];
  plugins?: { name: string; version: string }[];
}

const VERSION = "4.1.1";
const SPONSORBLOCK_ROUTE = /^PUT \/v4\/sessions\/[^/]+\/players\/[^/]+\/sponsorblock\/categories$/;

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function randomSessionId(): string {
  return crypto.randomUUID().replaceAll("-", "").slice(0, 16);
}

function errorResponse(status: number, error: string, message: string, path: string): Response {
  return Response.json({ timestamp: Date.now(), status, error, message, path }, { status });
}

// The encoded string is base64 JSON of the info, so the fake can decode any track it handed out.
export function fakeTrack(title: string, info: Partial<Omit<FakeTrackInfo, "title">> = {}): FakeTrack {
  const identifier = info.identifier ?? title.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  const full: FakeTrackInfo = {
    isSeekable: true,
    author: "Fake Artist",
    length: 180000,
    isStream: false,
    position: 0,
    uri: `https://www.youtube.com/watch?v=${identifier}`,
    artworkUrl: null,
    isrc: null,
    sourceName: "youtube",
    ...info,
    identifier,
    title,
  };
  return { encoded: Buffer.from(JSON.stringify(full)).toString("base64"), info: full, pluginInfo: {}, userData: {} };
}

function decodeTrack(encoded: string, userData: unknown): FakeTrack | undefined {
  try {
    const info: unknown = JSON.parse(Buffer.from(encoded, "base64").toString());
    if (!isObject(info) || typeof info.title !== "string") return undefined;
    return { encoded, info: info as unknown as FakeTrackInfo, pluginInfo: {}, userData: isObject(userData) ? userData : {} };
  } catch {
    return undefined;
  }
}

// undefined means the update carried an encoded track the fake cannot decode.
function resolveTrack(update: unknown, current: FakeTrack | null): FakeTrack | null | undefined {
  if (!isObject(update) || !("encoded" in update)) return current;
  if (update.encoded === null) return null;
  return typeof update.encoded === "string" ? decodeTrack(update.encoded, update.userData) : undefined;
}

function newPlayer(guildId: string): FakePlayer {
  return {
    guildId,
    track: null,
    volume: 100,
    paused: false,
    state: { time: Date.now(), position: 0, connected: false, ping: -1 },
    voice: { token: "", endpoint: "", sessionId: "" },
    filters: {},
  };
}

function applyUpdate(previous: FakePlayer, body: JsonObject, track: FakeTrack | null): FakePlayer {
  const voice = isObject(body.voice) ? { ...previous.voice, ...body.voice } : previous.voice;
  return {
    ...previous,
    track,
    volume: typeof body.volume === "number" ? body.volume : previous.volume,
    paused: typeof body.paused === "boolean" ? body.paused : previous.paused,
    filters: isObject(body.filters) ? body.filters : previous.filters,
    voice,
    state: {
      time: Date.now(),
      position: typeof body.position === "number" ? body.position : previous.state.position,
      connected: voice.token !== "",
      ping: previous.state.ping,
    },
  };
}

async function readBody(req: Request): Promise<unknown> {
  const text = await req.text();
  if (!text) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

function matchesQuery(track: FakeTrack, query: string): boolean {
  const needle = query.toLowerCase();
  return track.info.title.toLowerCase().includes(needle) || track.info.author.toLowerCase().includes(needle);
}

interface SessionRequest {
  players: Map<string, FakePlayer>;
  method: string;
  url: URL;
  body: unknown;
}

// Below the range the system hands out by itself (32768 and up), so nothing takes a stopped fake's port before it listens again.
function onStablePort<T>(listen: (port: number) => T): T {
  for (;;) {
    try {
      return listen(20_000 + Math.floor(Math.random() * 12_000));
    } catch (error) {
      if ((error as { code?: string }).code !== "EADDRINUSE") throw error;
    }
  }
}

// Differs per process: under `bun test --parallel` a client still reconnecting to a freed port may reach another worker's fake.
export const FAKE_PASSWORD = `fake-${process.pid}`;

export class FakeLavalink {
  readonly password: string;
  readonly requests: RecordedRequest[] = [];
  // Live sessions and their players; Lavalink without resuming drops a session when its websocket closes.
  readonly sessions = new Map<string, Map<string, FakePlayer>>();
  sessionId: string;
  connections = 0;
  // Rejects a request with this HTTP status and Lavalink's error body, without applying it; undefined lets it through.
  failWith: ((request: RecordedRequest) => number | undefined) | undefined;
  // Awaited before a search or link is loaded; an answer replaces the fake's own.
  onLoad: ((identifier: string) => Promise<JsonObject | undefined>) | undefined;
  // Lavalink without resuming: the next connection after one that claimed the session starts a new one.
  #sessionClaimed = false;
  #port: number;
  #server: Server<undefined> | undefined;
  // Each open socket and the session it claimed.
  readonly #playlists = new Map<string, JsonObject>();
  readonly #sockets = new Map<ServerWebSocket, string>();
  readonly #tracks: FakeTrack[];
  readonly #plugins: { name: string; version: string }[];

  constructor(options: FakeLavalinkOptions = {}) {
    this.#port = options.port ?? 0;
    this.password = options.password ?? FAKE_PASSWORD;
    this.sessionId = options.sessionId ?? randomSessionId();
    this.sessions.set(this.sessionId, new Map());
    this.#tracks = options.tracks ?? [];
    this.#plugins = options.plugins ?? [];
  }

  // The newest session's players; empty once that session is gone.
  get players(): Map<string, FakePlayer> {
    return this.sessions.get(this.sessionId) ?? new Map<string, FakePlayer>();
  }

  get port(): number {
    return this.#port;
  }

  listen(): void {
    const server = this.#port === 0 ? onStablePort((port) => this.#serve(port)) : this.#serve(this.#port);
    this.#server = server;
    this.#port = server.port ?? this.#port;
  }

  #serve(port: number): Server<undefined> {
    return Bun.serve({
      hostname: "127.0.0.1",
      port,
      fetch: (req, srv) => this.#handle(req, srv),
      websocket: {
        open: (ws) => {
          this.connections++;
          if (this.#sessionClaimed || !this.sessions.has(this.sessionId)) this.#newSession(randomSessionId());
          this.#sessionClaimed = true;
          this.#sockets.set(ws, this.sessionId);
          ws.send(JSON.stringify({ op: "ready", resumed: false, sessionId: this.sessionId }));
        },
        close: (ws) => {
          const sessionId = this.#sockets.get(ws);
          this.#sockets.delete(ws);
          if (sessionId !== undefined) this.sessions.delete(sessionId);
        },
        message: () => undefined,
      },
    });
  }

  async stop(): Promise<void> {
    await this.#server?.stop(true);
    this.#server = undefined;
    this.#sockets.clear();
    this.sessions.clear();
  }

  // Simulates a Lavalink container restart: same port, new session, players gone.
  async restart(newSessionId: string = randomSessionId()): Promise<void> {
    await this.stop();
    this.#newSession(newSessionId);
    this.#sessionClaimed = false;
    this.listen();
  }

  #newSession(sessionId: string): void {
    this.sessionId = sessionId;
    this.sessions.set(sessionId, new Map());
  }

  dropSockets(code?: number, reason?: string): void {
    for (const ws of this.#sockets.keys()) ws.close(code, reason);
  }

  addPlaylist(identifier: string, name: string, tracks: FakeTrack[]): void {
    this.#playlists.set(identifier, { loadType: "playlist", data: { info: { name, selectedTrack: -1 }, pluginInfo: {}, tracks } });
  }

  sendEvent(payload: JsonObject): void {
    const message = JSON.stringify(payload);
    for (const ws of this.#sockets.keys()) ws.send(message);
  }

  // Lavalink's periodic position report; repeating one position simulates a frozen player.
  sendPlayerUpdate(guildId: string, position: number, connected = true): void {
    this.sendEvent({ op: "playerUpdate", guildId, state: { time: Date.now(), position, connected, ping: 0 } });
  }

  async #handle(req: Request, server: Server<undefined>): Promise<Response | undefined> {
    const url = new URL(req.url);
    if (req.headers.get("authorization") !== this.password) {
      return errorResponse(401, "Unauthorized", "Unauthorized", url.pathname);
    }
    if (url.pathname === "/v4/websocket") {
      return server.upgrade(req) ? undefined : errorResponse(400, "Bad Request", "Upgrade failed", url.pathname);
    }
    const body = await readBody(req);
    const request = { method: req.method, path: url.pathname, query: url.searchParams, headers: req.headers, body };
    this.requests.push(request);
    const status = this.failWith?.(request);
    if (status !== undefined) return errorResponse(status, "Rejected", "Rejected by the test", url.pathname);
    const answer = url.pathname === "/v4/loadtracks" ? await this.onLoad?.(url.searchParams.get("identifier") ?? "") : undefined;
    return answer ? Response.json(answer) : this.#route(req.method, url, body);
  }

  #fixedRoute(method: string, url: URL): Response | undefined {
    const route = `${method} ${url.pathname}`;
    if (route === "GET /version") return new Response(VERSION);
    if (route === "GET /v4/info") return Response.json(this.#info());
    if (route === "GET /v4/loadtracks") return Response.json(this.#loadTracks(url.searchParams.get("identifier") ?? ""));
    // youtube-source's poToken hot-swap route.
    if (route === "POST /youtube") return new Response(null, { status: 204 });
    if (SPONSORBLOCK_ROUTE.test(route)) return new Response(null, { status: 204 });
    return undefined;
  }

  #route(method: string, url: URL, body: unknown): Response {
    const path = url.pathname;
    const fixed = this.#fixedRoute(method, url);
    if (fixed) return fixed;
    const match = /^\/v4\/sessions\/([^/]+)(\/players(?:\/([^/]+))?)?$/.exec(path);
    if (!match) return errorResponse(404, "Not Found", "Not Found", path);
    const players = this.sessions.get(String(match[1]));
    if (!players) return errorResponse(404, "Not Found", "Session not found", path);
    return this.#session({ players, method, url, body }, match[2] !== undefined, match[3]);
  }

  #session(request: SessionRequest, isPlayers: boolean, guildId: string | undefined): Response {
    const { players, method, url, body } = request;
    if (!isPlayers && method === "PATCH") {
      const update = isObject(body) ? body : {};
      return Response.json({ resuming: update.resuming ?? false, timeout: update.timeout ?? 60 });
    }
    if (isPlayers && guildId === undefined && method === "GET") return Response.json([...players.values()]);
    if (guildId !== undefined) return this.#player(request, guildId);
    return errorResponse(405, "Method Not Allowed", "Method Not Allowed", url.pathname);
  }

  #player(request: SessionRequest, guildId: string): Response {
    const { players, method, url } = request;
    const path = url.pathname;
    const existing = players.get(guildId);
    if (method === "PATCH") return this.#patchPlayer(request, existing ?? newPlayer(guildId));
    if (method === "DELETE") {
      players.delete(guildId);
      return new Response(null, { status: 204 });
    }
    if (method === "GET" && existing) return Response.json(existing);
    if (method === "GET") return errorResponse(404, "Not Found", "Player not found", path);
    return errorResponse(405, "Method Not Allowed", "Method Not Allowed", path);
  }

  #patchPlayer(request: SessionRequest, previous: FakePlayer): Response {
    const { players, url, body } = request;
    const noReplace = url.searchParams.get("noReplace") === "true";
    const update = isObject(body) ? body : {};
    const keep = noReplace && previous.track !== null;
    const track = keep ? previous.track : resolveTrack(update.track, previous.track);
    if (track === undefined) return errorResponse(400, "Bad Request", "Invalid encoded track", url.pathname);
    const player = applyUpdate(previous, update, track);
    players.set(player.guildId, player);
    if (track !== previous.track) setTimeout(() => this.#sendTrackChange(player.guildId, previous.track, track), 0);
    return Response.json(player);
  }

  // Like Lavalink, a new track ends the old one as "replaced" and a null track ends it as "stopped".
  // The start follows the response, as Lavalink starts the track after answering; it fires even when paused.
  #sendTrackChange(guildId: string, previous: FakeTrack | null, track: FakeTrack | null): void {
    if (previous !== null) this.sendEvent({ op: "event", type: "TrackEndEvent", guildId, track: previous, reason: track === null ? "stopped" : "replaced" });
    if (track !== null) this.sendEvent({ op: "event", type: "TrackStartEvent", guildId, track });
  }

  #info(): JsonObject {
    const [major = 4, minor = 0, patch = 0] = VERSION.split(".").map(Number);
    return {
      version: { semver: VERSION, major, minor, patch, preRelease: null, build: null },
      buildTime: 0,
      git: { branch: "main", commit: "fake", commitTime: 0 },
      jvm: "21",
      lavaplayer: "2.2.2",
      sourceManagers: ["youtube", "soundcloud"],
      filters: ["volume", "equalizer", "karaoke", "timescale", "tremolo", "vibrato", "rotation", "distortion", "channelMix", "lowPass"],
      plugins: this.#plugins,
    };
  }

  #loadTracks(identifier: string): JsonObject {
    const playlist = this.#playlists.get(identifier);
    if (playlist) return playlist;
    const search = /^[a-z]+search:(.*)$/s.exec(identifier);
    if (search) {
      const found = this.#tracks.filter((track) => matchesQuery(track, search[1] ?? ""));
      return found.length ? { loadType: "search", data: found } : { loadType: "empty", data: {} };
    }
    const track = this.#tracks.find((t) => t.info.uri === identifier || t.info.identifier === identifier);
    return track ? { loadType: "track", data: track } : { loadType: "empty", data: {} };
  }
}

export function startFakeLavalink(options?: FakeLavalinkOptions): Promise<FakeLavalink> {
  const fake = new FakeLavalink(options);
  fake.listen();
  return Promise.resolve(fake);
}
