// The current song as the status of the voice channel, for VOICE_CHANNEL_STATUS.
import { type Client, RESTJSONErrorCodes, type RESTPutAPIChannelVoiceStatusJSONBody } from "discord.js";
import type { LavalinkManager, Player, Track } from "lavalink-client";
import { logger } from "../logger.ts";
import { finishWithin } from "../runtime.ts";
import type { VoiceStatusStore } from "../settings/voiceStatuses.ts";
import { truncateText } from "./text.ts";

const MAX_STATUS_LENGTH = 500;
// The bot leaves voice only after its status is cleared, so a slow Discord must not hold it there.
const CLEAR_TIMEOUT_MS = 1000;
// Gateway "Request Channel Info", which discord.js does not wrap.
const REQUEST_CHANNEL_INFO = 43;
const NO_PERMISSION: ReadonlySet<unknown> = new Set([RESTJSONErrorCodes.MissingAccess, RESTJSONErrorCodes.MissingPermissions]);

export function statusText({ title, author }: Pick<Track["info"], "title" | "author">): string {
  const song = title.toLowerCase().includes(author.toLowerCase()) ? title : `${title} - ${author}`;
  return truncateText(`🎵 ${song}`, MAX_STATUS_LENGTH);
}

const isUnknownChannel = (error: unknown): boolean => error instanceof Error && "code" in error && error.code === RESTJSONErrorCodes.UnknownChannel;

function lacksPermission(error: unknown): boolean {
  return error instanceof Error && "code" in error && NO_PERMISSION.has(error.code);
}

interface ChannelInfo {
  id: string;
  status?: string | null;
}

interface StatusRest {
  put(path: `/${string}`, options: { body: RESTPutAPIChannelVoiceStatusJSONBody }): Promise<unknown>;
}

export class VoiceStatus {
  // The channel that shows a status, by guild.
  readonly #channels = new Map<string, string>();
  // The last clear, by guild.
  readonly #clears = new Map<string, Promise<unknown>>();
  readonly #warned = new Set<string>();

  constructor(
    private readonly rest: StatusRest,
    readonly store: VoiceStatusStore,
  ) {}

  // Never rejects. Also waits for a clear that is already on its way.
  async clear(guildId: string): Promise<void> {
    const channelId = this.#channels.get(guildId);
    if (channelId) {
      this.#channels.delete(guildId);
      const request = this.#erase(guildId, channelId).catch((error: unknown) => {
        logger.debug(`Could not clear the voice channel status in guild ${guildId}:`, error);
      });
      this.#clears.set(guildId, finishWithin(request, CLEAR_TIMEOUT_MS));
    }
    await this.#clears.get(guildId);
  }

  show(guildId: string, channelId: string | null, track: Track | null): void {
    if (!channelId || !track) return;
    if (this.#channels.get(guildId) !== channelId) void this.clear(guildId);
    this.#channels.set(guildId, channelId);
    this.#display(guildId, channelId, statusText(track.info)).catch((error: unknown) => this.#report(guildId, error));
  }

  // What Discord shows now, against what an earlier status of ours left. A text that is not ours is someone else's.
  async settle(guildId: string, channels: readonly ChannelInfo[]): Promise<void> {
    for (const { channelId, status, accepted } of this.store.ofGuild(guildId)) {
      const current = channels.find((channel) => channel.id === channelId)?.status;
      // Nothing known, or a song already shows there again.
      if (current === undefined || this.#channels.get(guildId) === channelId) continue;
      if (current === null || (current !== status && current !== accepted)) this.store.remove(channelId);
      else await this.#erase(guildId, channelId).catch((error: unknown) => logger.debug(`Could not clear an old voice channel status in guild ${guildId}:`, error));
    }
  }

  // Saved before it shows, so a crash in between leaves no status without a row.
  async #display(guildId: string, channelId: string, text: string): Promise<void> {
    this.store.add({ guildId, channelId, status: text });
    await this.#put(channelId, text);
    this.store.accept(channelId, text);
  }

  async #erase(guildId: string, channelId: string): Promise<void> {
    try {
      await this.#put(channelId, null);
    } catch (error) {
      if (!isUnknownChannel(error)) throw error;
    }
    // A song that started meanwhile shows there again.
    if (this.#channels.get(guildId) !== channelId) this.store.remove(channelId);
  }

  async #put(channelId: string, status: string | null): Promise<void> {
    await this.rest.put(`/channels/${channelId}/voice-status`, { body: { status } });
  }

  #report(guildId: string, error: unknown): void {
    if (!lacksPermission(error) || this.#warned.has(guildId)) {
      logger.debug(`Could not set the voice channel status in guild ${guildId}:`, error);
      return;
    }
    this.#warned.add(guildId);
    logger.warn(`Could not set the voice channel status in guild ${guildId}: the bot needs the "Set Voice Channel Status" permission there`);
  }
}

// Outside the channel Discord asks for one more permission, so the status goes before the bot does. Every way out of
// voice goes through disconnect(), and lavalink-client has no event before it.
// shortcut: a song the web API queues while this waits is lost with the player (slash commands wait), make it wait too if that is ever reported.
function clearBeforeLeaving(player: Player, status: VoiceStatus): void {
  const disconnect = player.disconnect.bind(player);
  player.disconnect = async (force) => {
    await status.clear(player.guildId);
    return disconnect(force);
  };
}

// Drops the rows that can never be cleared and asks Discord what the other channels show.
function askAbout(client: Client, store: VoiceStatusStore, guildId: string): void {
  const guild = client.guilds.cache.get(guildId);
  if (!guild) return store.removeGuild(guildId);
  // Its channels are unknown while Discord has it down.
  if (!guild.available) return;
  for (const { channelId } of store.ofGuild(guildId)) {
    if (!guild.channels.cache.has(channelId)) store.remove(channelId);
  }
  if (store.ofGuild(guildId).length > 0) guild.shard.send({ op: REQUEST_CHANNEL_INFO, d: { guild_id: guildId, fields: ["status"] } });
}

interface ChannelInfoPacket {
  t?: string;
  d: { guild_id: string; channels: ChannelInfo[] };
}

// Clears what a crash or hard restart left behind. Also with VOICE_CHANNEL_STATUS off: it may have been on before.
export function cleanUpVoiceStatus(client: Client, status: VoiceStatus): void {
  const { store } = status;
  client.once("clientReady", () => store.guildIds().forEach((guildId) => askAbout(client, store, guildId)));
  client.on("guildAvailable", ({ id }) => askAbout(client, store, id));
  // In the channel the bot may clear what Discord refused from outside without "Manage Channels".
  client.on("voiceStateUpdate", (before, { id, channelId, guild }) => {
    if (id !== client.user?.id || before.channelId === channelId) return;
    if (store.ofGuild(guild.id).some((row) => row.channelId === channelId)) askAbout(client, store, guild.id);
  });
  client.on("raw", ({ t, d }: ChannelInfoPacket) => {
    if (t === "CHANNEL_INFO") void status.settle(d.guild_id, d.channels);
  });
  client.on("guildDelete", (guild) => store.removeGuild(guild.id));
}

export function showVoiceStatus(manager: LavalinkManager, status: VoiceStatus): void {
  manager.on("playerCreate", (player) => clearBeforeLeaving(player, status));
  manager.on("trackStart", (player, track) => {
    // Its status is already cleared, and nothing would clear this one.
    if (player.getData("internal_destroystatus") !== true) status.show(player.guildId, player.voiceChannelId, track);
  });
  manager.on("playerMove", (player, _from, channelId) => status.show(player.guildId, channelId, player.queue.current));
  manager.on("queueEnd", (player) => void status.clear(player.guildId));
}
