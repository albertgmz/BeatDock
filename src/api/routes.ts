// Every endpoint: its path, the schema of its body and what it does. Playback rules live in player/actions.ts.
import { ChannelType } from "discord.js";
import type { Player, Track, UnresolvedTrack } from "lavalink-client";
import { collectStatus, scrub, statusSecrets } from "../commands/status.ts";
import { stopPlayback } from "../commands/playbackContext.ts";
import { createGuildPlayer, searchTracks, showPlayer, type TrackSearch } from "../discord/guildPlayer.ts";
import { requesterId } from "../discord/playerMessage.ts";
import { isAlone, startEmptyChannelTimer } from "../events/voiceStateUpdate.ts";
import { checkPlaybackQuery } from "../guards/query.ts";
import { HISTORY_LIMIT } from "../history/store.ts";
import { type MessageKey, translate } from "../i18n.ts";
import { logger } from "../logger.ts";
import {
  type ActionResult,
  type Args,
  back,
  clear,
  enqueue,
  jumpTo,
  pause,
  radio,
  resume,
  seek,
  setAutoplay,
  setLoop,
  setVolume,
  shuffle,
  skip,
} from "../player/actions.ts";
import type { ApiContext, ApiGuild, ApiMember, ApiStageChannel, ApiVoiceChannel } from "./context.ts";
import { type BodySchema, objectSchema } from "./schema.ts";

// A playlist queued over the API stops here.
const PLAYLIST_CAP = 100;
const STATS_PERIOD_MS = 30 * 24 * 60 * 60 * 1000;
const STATS_FRESH_MS = 60_000;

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

function guildOf(ctx: ApiContext, guildId: string): ApiGuild {
  const guild = ctx.client.guilds.cache.get(guildId);
  if (!guild) throw new ApiError(404, "UNKNOWN_GUILD", "The bot is not in that guild");
  return guild;
}

function guildView(ctx: ApiContext, guild: ApiGuild): object {
  const player = playerOf(ctx, guild.id);
  return {
    id: guild.id,
    name: guild.name,
    iconUrl: guild.iconURL({ size: 64 }),
    playing: player?.playing ?? false,
    voiceChannelId: player?.voiceChannelId ?? null,
  };
}

// The voice channels the bot can see, in Discord's order: by category, then by position.
function voiceChannels(guild: ApiGuild): ApiVoiceChannel[] {
  return [...guild.channels.cache.values()]
    .filter((channel): channel is ApiVoiceChannel => channel.type === ChannelType.GuildVoice && channel.viewable)
    .sort((a, b) => (a.parent?.rawPosition ?? -1) - (b.parent?.rawPosition ?? -1) || a.rawPosition - b.rawPosition);
}

// Joinable is false in a full channel even for the bot inside it, which can still play there.
function canPlayIn(channel: ApiVoiceChannel, botChannelId?: string | null): boolean {
  return channel.speakable && (channel.id === botChannelId || channel.joinable);
}

const people = (channel: Pick<ApiVoiceChannel, "members">): ApiMember[] => [...channel.members.values()].filter((member) => !member.user.bot);
const listeners = (channel: ApiVoiceChannel): number => people(channel).length;

function personView(member: ApiMember): { id: string; name: string; avatarUrl: string } {
  return { id: member.id, name: member.displayName, avatarUrl: member.displayAvatarURL({ size: 64, forceStatic: true }) };
}

const peopleView = (channel: Pick<ApiVoiceChannel, "members">): object[] =>
  people(channel).map((member) => ({ ...personView(member), deaf: member.voice.deaf === true }));

function channelView(channel: ApiVoiceChannel, botChannelId?: string | null): object {
  return {
    id: channel.id,
    name: channel.name,
    listeners: listeners(channel),
    full: channel.full,
    joinable: canPlayIn(channel, botChannelId),
  };
}

function channelsView(ctx: ApiContext, guildId: string): object {
  const botChannelId = playerOf(ctx, guildId)?.voiceChannelId;
  return { channels: voiceChannels(guildOf(ctx, guildId)).map((channel) => channelView(channel, botChannelId)) };
}

function serverView(ctx: ApiContext, guild: ApiGuild): object {
  const playerChannelId = playerOf(ctx, guild.id)?.voiceChannelId ?? null;
  return {
    guildId: guild.id,
    guildName: guild.name,
    iconUrl: guild.iconURL({ size: 64 }),
    members: guild.memberCount,
    playerChannelId,
    channels: voiceChannels(guild).map((channel) => ({ ...channelView(channel, playerChannelId), people: peopleView(channel) })),
  };
}

const statsSince = (): number => Date.now() - STATS_PERIOD_MS;

// Adding up a long history holds the whole bot, so each answer serves for a minute. The key is the guild, "" for all.
const statsAnswers = new WeakMap<ApiContext["history"], Map<string, { at: number; answer: object }>>();

async function freshStats({ history }: ApiContext, key: string, load: () => object | Promise<object>): Promise<object> {
  const answers = statsAnswers.get(history) ?? new Map<string, { at: number; answer: object }>();
  statsAnswers.set(history, answers);
  const known = answers.get(key);
  if (known && Date.now() - known.at < STATS_FRESH_MS) return known.answer;
  const answer = await load();
  answers.set(key, { at: Date.now(), answer });
  return answer;
}

function allStats(ctx: ApiContext): object {
  const since = statsSince();
  return { since, ...ctx.history.stats(since) };
}

async function guildStats(ctx: ApiContext, { id, members }: ApiGuild): Promise<object> {
  const since = statsSince();
  const stats = ctx.history.stats(since, id, ctx.client.user?.id);
  const requesters = await Promise.all(
    stats.requesters.map(async ({ id, plays }) => {
      const known = await members.fetch(id).then(personView, () => ({ id, name: null, avatarUrl: null }));
      return { ...known, plays };
    }),
  );
  return { since, ...stats, requesters };
}

const guildStatsOf = (ctx: ApiContext, guild: ApiGuild): Promise<object> => freshStats(ctx, guild.id, () => guildStats(ctx, guild));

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
    artworkUrl: info.artworkUrl ?? null,
    source: info.sourceName ?? null,
    durationMs: info.isStream ? 0 : (info.duration ?? 0),
    isStream: info.isStream ?? false,
    requesterId: requesterId(track.requester) ?? null,
  };
}

function playerView(ctx: ApiContext, player: Player): object {
  const track = player.queue.current;
  const guild = ctx.client.guilds.cache.get(player.guildId);
  const waiting = !!track && !player.paused && !!guild && isAlone(voiceChannelOf(guild, player.voiceChannelId), ctx.client.user?.id);
  return {
    voiceChannelId: player.voiceChannelId,
    playing: player.playing,
    paused: player.paused,
    volume: player.volume,
    loop: player.repeatMode,
    autoplay: ctx.state.isAutoplay(player.guildId),
    // The track is held until someone joins the channel.
    waiting,
    // The client works out the position as if the track moved.
    positionMs: waiting ? player.lastPosition : player.position,
    track: track ? trackView(track) : null,
    queueLength: player.queue.tracks.length,
  };
}

function voiceChannelOf(guild: ApiGuild, channelId: string | null): ApiVoiceChannel | ApiStageChannel | undefined {
  const channel = channelId === null ? undefined : guild.channels.cache.get(channelId);
  return channel?.type === ChannelType.GuildVoice || channel?.type === ChannelType.GuildStageVoice ? channel : undefined;
}

function roomView(ctx: ApiContext, guild: ApiGuild): object[] {
  const player = playerOf(ctx, guild.id);
  if (!player?.queue.current) return [];
  const channel = voiceChannelOf(guild, player.voiceChannelId);
  return [
    {
      guildId: guild.id,
      guildName: guild.name,
      channelId: player.voiceChannelId,
      channelName: channel?.name ?? null,
      player: playerView(ctx, player),
      listeners: channel ? peopleView(channel) : [],
    },
  ];
}

async function status(ctx: ApiContext): Promise<unknown> {
  const snapshot = await collectStatus(ctx);
  const secrets = statusSecrets(ctx.config, [...ctx.lavalink.manager.nodeManager.nodes.values()][0]);
  const clean = (_: string, value: unknown): unknown => (typeof value === "string" ? scrub(value, secrets) : value);
  return JSON.parse(JSON.stringify(snapshot, clean));
}

const requester = (ctx: ApiContext): { id: string } => ({ id: ctx.client.user?.id ?? "" });

function lavalinkError(what: string, error: unknown): ApiError {
  logger.error(`API: Lavalink could not ${what}:`, error);
  return new ApiError(502, "LAVALINK_ERROR", `Lavalink could not ${what}`);
}

// Asks the node, not a player: a guild without one gets it only once there is something to play.
async function search(ctx: ApiContext, guildId: string, query: string): Promise<TrackSearch> {
  const { manager } = ctx.lavalink;
  try {
    const node = playerOf(ctx, guildId)?.node ?? manager.nodeManager.leastUsedNodes()[0];
    if (!node) throw new Error("no Lavalink node is connected");
    const found = await searchTracks({ LavalinkManager: manager, search: node.search.bind(node) }, query, requester(ctx));
    return { ...found, tracks: found.tracks.slice(0, PLAYLIST_CAP) };
  } catch (error) {
    throw lavalinkError("run the search", error);
  }
}

function requireLavalink(ctx: ApiContext): void {
  if (!ctx.lavalink.isAvailable()) throw new ApiError(503, "LAVALINK_UNAVAILABLE", message(ctx, "LAVALINK_UNAVAILABLE"));
}

interface PlayRequest {
  found: TrackSearch;
  next: boolean;
}

type Queued = ActionResult<{ tracks: Track[] }>;
type PlayTarget = { player: Player } | { join: ApiVoiceChannel };

// Where a play request goes: the guild's player, or the voice channel to join for a new one. Like /play, it never moves the bot.
function playTarget(ctx: ApiContext, guildId: string, channelId: string | undefined): PlayTarget {
  const player = playerOf(ctx, guildId);
  if (player) {
    if (channelId !== undefined && channelId !== player.voiceChannelId) {
      throw new ApiError(409, "OTHER_VOICE_CHANNEL", "The bot is in another voice channel of this guild; stop it there first");
    }
    return { player };
  }
  if (channelId === undefined) throw new ApiError(409, "NO_PLAYER", "The bot is not in a voice channel of this guild; pass channelId or use /play first");
  const channel = voiceChannels(guildOf(ctx, guildId)).find((candidate) => candidate.id === channelId);
  if (!channel) throw new ApiError(404, "UNKNOWN_CHANNEL", "The bot sees no voice channel with that id in this guild");
  if (!canPlayIn(channel)) throw new ApiError(409, "CHANNEL_NOT_JOINABLE", "The bot cannot join or speak in that voice channel");
  return { join: channel };
}

const playerGone = (): ApiError => new ApiError(409, "PLAYER_GONE", "Playback was stopped while the request was running");

async function queueTracks(ctx: ApiContext, player: Player, { found, next }: PlayRequest): Promise<Queued> {
  let result: Queued;
  try {
    if (!player.connected) await player.connect();
    result = await enqueue(player, found, { next, requester: requester(ctx) });
  } catch (error) {
    throw lavalinkError("start playback", error);
  }
  if (playerOf(ctx, player.guildId) !== player) throw playerGone();
  return result;
}

// Leaves voice after a failed start, unless another request (a /play in Discord) already queued tracks in the player.
// Leaving can fail too (Lavalink gone); the request's own error is the one to report.
async function leave(ctx: ApiContext, player: Player): Promise<void> {
  if (playerOf(ctx, player.guildId) !== player || player.queue.current || player.queue.tracks.length > 0) return;
  await player.destroy().catch((error: unknown) => logger.warn(`API: could not leave voice in guild ${player.guildId}:`, error));
}

// Joins under way, by guild. Other plays wait for them, so they never use a player that a failed start is about to destroy.
const joining = new Map<string, Promise<void>>();

async function joinSettled(guildId: string): Promise<void> {
  while (joining.has(guildId)) await joining.get(guildId);
}

// The voice channel's own chat gets the player message, for whoever listens there. In an empty channel the bot's
// empty-channel timer starts, as when everyone leaves: nothing else would end playback there.
async function joinAndQueue(ctx: ApiContext, guildId: string, channel: ApiVoiceChannel, request: PlayRequest): Promise<Queued> {
  const { promise, resolve } = Promise.withResolvers<void>();
  joining.set(guildId, promise);
  try {
    const player = createGuildPlayer(ctx, { guildId, voiceChannelId: channel.id, textChannelId: channel.id });
    const result = await queueTracks(ctx, player, request).catch(async (error: unknown) => {
      await leave(ctx, player);
      throw error;
    });
    if (listeners(channel) === 0) startEmptyChannelTimer(ctx, guildId);
    return result;
  } finally {
    joining.delete(guildId);
    resolve();
  }
}

async function play(ctx: ApiContext, { guildId, body }: RouteInput): Promise<unknown> {
  const check = await checkPlaybackQuery(body.query as string);
  if (!check.ok) throw new ApiError(400, check.reason, message(ctx, check.reason));
  const channelId = body.channelId as string | undefined;
  await joinSettled(guildId);
  const before = playTarget(ctx, guildId, channelId);
  requireLavalink(ctx);
  const found = await search(ctx, guildId, check.query);
  await joinSettled(guildId);
  if ("player" in before && playerOf(ctx, guildId) !== before.player) throw playerGone();
  if (found.tracks.length === 0) return outcome(ctx, { ok: false, key: "NO_RESULTS" });
  // Resolved again: another request may have started a player during the search.
  const target = playTarget(ctx, guildId, channelId);
  const request = { found, next: body.next === true };
  const result = "player" in target ? await queueTracks(ctx, target.player, request) : await joinAndQueue(ctx, guildId, target.join, request);
  const player = playerOf(ctx, guildId);
  // As /play does: refreshes the player message, or posts one if the player has none (an idle 24/7 player).
  if (player?.textChannelId) await showPlayer(ctx, player, player.textChannelId);
  return { ...outcome(ctx, result), queued: result.ok ? result.tracks.length : 0 };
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
    guilds: [...ctx.client.guilds.cache.values()].map((guild) => guildView(ctx, guild)),
  })),
  read("/guilds/{id}/channels", "Lists the voice channels the bot can see, and whether it can play in each", (ctx, { guildId }) =>
    channelsView(ctx, guildId),
  ),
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
  read("/guilds/{id}/stats", "Adds up the guild's last 30 days: plays, hours, and the top tracks, artists, people and sources", (ctx, { guildId }) =>
    guildStatsOf(ctx, guildOf(ctx, guildId)),
  ),
  read("/stats", "Adds up the last 30 days of every guild together, naming nobody", (ctx) => freshStats(ctx, "", () => allStats(ctx))),
  read("/channels", "Lists every server with its voice channels and the people in them", (ctx) => ({
    servers: [...ctx.client.guilds.cache.values()].map((guild) => serverView(ctx, guild)),
  })),
  read("/live", "Lists what every server is playing right now, and who is listening", (ctx) => ({
    rooms: [...ctx.client.guilds.cache.values()].flatMap((guild) => roomView(ctx, guild)),
  })),
  read("/status", "Bot and Lavalink diagnostics", status),
  {
    method: "POST",
    path: "/guilds/{id}/play",
    summary: "Queues a song or playlist; with channelId, a bot that is not in voice joins that channel first",
    body: objectSchema(
      {
        query: { type: "string", minLength: 1, maxLength: 500 },
        next: { type: "boolean" },
        channelId: { type: "string", minLength: 1, maxLength: 32 },
      },
      ["query"],
    ),
    handle: play,
  },
  action("pause", "Pauses playback", pause),
  action("resume", "Resumes playback", resume),
  action("skip", "Skips the current track", skip),
  action("back", "Plays the previous track", back),
  action("stop", "Stops playback and clears the queue", stop),
  action("shuffle", "Shuffles the queue", shuffle),
  action("clear", "Clears the queue; the current track keeps playing", clear),
  action(
    "autoplay",
    "Turns autoplay on or off",
    (player, ctx, body) => setAutoplay(player, ctx, body.enabled as boolean),
    objectSchema({ enabled: { type: "boolean" } }, ["enabled"]),
  ),
  action("radio", "Queues songs like the current one behind the queue, and turns autoplay on", (player, ctx) =>
    radio(player, ctx, { target: ctx.config.autoplayTargetCount }),
  ),
  action(
    "jump",
    "Skips to a queued track, by its zero-based index in the queue",
    (player, ctx, body) => jumpTo(player, ctx, body.index as number),
    objectSchema({ index: { type: "integer", minimum: 0, maximum: 1_000_000 } }, ["index"]),
  ),
  action(
    "seek",
    "Moves the current track to a position; past its end counts as the end. With trackUri, only if that is still the current track",
    (player, ctx, body) => seek(player, ctx, body.positionMs as number, body.trackUri as string | undefined),
    objectSchema({ positionMs: { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER }, trackUri: { type: "string" } }, ["positionMs"]),
  ),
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
