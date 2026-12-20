// Every endpoint: its path, the schema of its body and what it does. Playback rules live in player/actions.ts.
import type { Player, Track, UnresolvedTrack } from "lavalink-client";
import { collectStatus, scrub, statusSecrets } from "../commands/status.ts";
import { stopPlayback } from "../commands/playbackContext.ts";
import { searchTracks } from "../discord/guildPlayer.ts";
import { requesterId } from "../discord/playerMessage.ts";
import { checkPlaybackQuery } from "../guards/query.ts";
import { HISTORY_LIMIT } from "../history/store.ts";
import { type MessageKey, translate } from "../i18n.ts";
import { logger } from "../logger.ts";
import { type ActionResult, type Args, back, enqueue, pause, resume, setLoop, setVolume, shuffle, skip } from "../player/actions.ts";
import type { ApiContext } from "./context.ts";
import { type BodySchema, objectSchema } from "./schema.ts";

// A playlist queued over the API stops here.
const PLAYLIST_CAP = 100;

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly headers?: Record<string, string>,
  ) {
    super(message);
  }
}

export interface RouteInput {
  guildId: string;
  body: Record<string, unknown>;
}

export interface Route {
  method: "GET" | "POST";
  path: string;
  summary: string;
  body?: BodySchema;
  handle(ctx: ApiContext, input: RouteInput): unknown;
}

function message(ctx: ApiContext, key: MessageKey, args: Args = []): string {
  const locale = ctx.config.defaultLanguage;
  return translate(locale, key, ...args.map((arg) => arg ?? translate(locale, "UNKNOWN_TITLE")));
}

function playerOf(ctx: ApiContext, guildId: string): Player | undefined {
  return ctx.lavalink.manager.getPlayer(guildId);
}

function outcome(ctx: ApiContext, result: ActionResult): { ok: true; code: MessageKey; message: string } {
  const text = message(ctx, result.key, result.args);
  if (!result.ok) throw new ApiError(409, result.key, text);
  return { ok: true, code: result.key, message: text };
}

function trackView(track: Track | UnresolvedTrack): object {
  const { info } = track;
  return {
    title: info.title,
    author: info.author ?? null,
    uri: info.uri ?? null,
    source: info.sourceName ?? null,
    durationMs: info.isStream ? 0 : (info.duration ?? 0),
    isStream: info.isStream ?? false,
    requesterId: requesterId(track.requester) ?? null,
  };
}

function playerView(ctx: ApiContext, player: Player): object {
  const track = player.queue.current;
  return {
    voiceChannelId: player.voiceChannelId,
    playing: player.playing,
    paused: player.paused,
    volume: player.volume,
    loop: player.repeatMode,
    autoplay: ctx.state.isAutoplay(player.guildId),
    positionMs: player.position,
    track: track ? trackView(track) : null,
    queueLength: player.queue.tracks.length,
  };
}

async function status(ctx: ApiContext): Promise<unknown> {
  const snapshot = await collectStatus(ctx);
  const secrets = statusSecrets(ctx.config, [...ctx.lavalink.manager.nodeManager.nodes.values()][0]);
  const clean = (_: string, value: unknown): unknown => (typeof value === "string" ? scrub(value, secrets) : value);
  return JSON.parse(JSON.stringify(snapshot, clean));
}

async function search(player: Player, query: string, ctx: ApiContext): ReturnType<typeof searchTracks> {
  try {
    return await searchTracks(player, query, { id: ctx.client.user?.id ?? "" });
  } catch (error) {
    logger.error("API search failed:", error);
    throw new ApiError(502, "LAVALINK_ERROR", "Lavalink could not run the search");
  }
}

function requireLavalink(ctx: ApiContext): void {
  if (!ctx.lavalink.isAvailable()) throw new ApiError(503, "LAVALINK_UNAVAILABLE", message(ctx, "LAVALINK_UNAVAILABLE"));
}

// The API cannot pick a voice channel, so it only adds to a player the guild already has.
async function play(ctx: ApiContext, { guildId, body }: RouteInput): Promise<unknown> {
  const check = await checkPlaybackQuery(body.query as string);
  if (!check.ok) throw new ApiError(400, check.reason, message(ctx, check.reason));
  const player = playerOf(ctx, guildId);
  if (!player) throw new ApiError(409, "NO_PLAYER", "The bot is not in a voice channel of this guild; use /play first");
  requireLavalink(ctx);
  if (!player.connected) await player.connect();
  const found = await search(player, check.query, ctx);
  const result = await enqueue(
    player,
    { ...found, tracks: found.tracks.slice(0, PLAYLIST_CAP) },
    { next: body.next === true, requester: { id: ctx.client.user?.id ?? "" } },
  );
  const reply = outcome(ctx, result);
  if (ctx.playerMessages.has(guildId)) await ctx.playerMessages.update(guildId);
  return { ...reply, queued: result.ok ? result.tracks.length : 0 };
}

function read(path: string, summary: string, handle: Route["handle"]): Route {
  return { method: "GET", path, summary, handle };
}

type Action = (player: Player | undefined, ctx: ApiContext, body: Record<string, unknown>) => Promise<ActionResult>;

function action(name: string, summary: string, run: Action, body?: BodySchema): Route {
  return {
    method: "POST",
    path: `/guilds/{id}/${name}`,
    summary,
    body,
    handle: async (ctx, input) => {
      const player = playerOf(ctx, input.guildId);
      if (player) requireLavalink(ctx);
      return outcome(ctx, await run(player, ctx, input.body));
    },
  };
}

const stop: Action = (player, ctx) =>
  player ? stopPlayback(player, ctx) : Promise.resolve({ ok: false, key: "NOTHING_PLAYING" });

export const ROUTES: readonly Route[] = [
  read("/guilds", "Lists the guilds the bot is in", (ctx) => ({
    guilds: [...ctx.client.guilds.cache.values()].map(({ id, name }) => ({ id, name, playing: playerOf(ctx, id)?.playing ?? false })),
  })),
  read("/guilds/{id}/player", "Shows what is playing", (ctx, { guildId }) => {
    const player = playerOf(ctx, guildId);
    return { player: player ? playerView(ctx, player) : null };
  }),
  read("/guilds/{id}/queue", "Lists the queued tracks", (ctx, { guildId }) => ({
    tracks: playerOf(ctx, guildId)?.queue.tracks.map(trackView) ?? [],
  })),
  read("/guilds/{id}/history", "Lists recently played tracks, newest first", (ctx, { guildId }) => ({
    tracks: ctx.history.list(guildId, { limit: HISTORY_LIMIT, offset: 0 }),
  })),
  read("/status", "Bot and Lavalink diagnostics", status),
  {
    method: "POST",
    path: "/guilds/{id}/play",
    summary: "Queues a song or playlist (the bot must already be in voice)",
    body: objectSchema({ query: { type: "string", minLength: 1, maxLength: 500 }, next: { type: "boolean" } }, ["query"]),
    handle: play,
  },
  action("pause", "Pauses playback", pause),
  action("resume", "Resumes playback", resume),
  action("skip", "Skips the current track", skip),
  action("back", "Plays the previous track", back),
  action("stop", "Stops playback and clears the queue", stop),
  action("shuffle", "Shuffles the queue", shuffle),
  action(
    "loop",
    "Sets the loop mode",
    (player, ctx, body) => setLoop(player, ctx, body.mode as "off" | "track" | "queue"),
    objectSchema({ mode: { type: "string", enum: ["off", "track", "queue"] } }, ["mode"]),
  ),
  action(
    "volume",
    "Sets the volume",
    (player, ctx, body) => setVolume(player, ctx, body.level as number),
    objectSchema({ level: { type: "integer", minimum: 0, maximum: 100 } }, ["level"]),
  ),
];
