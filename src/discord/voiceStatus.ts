// The current song as the status of the voice channel, for VOICE_CHANNEL_STATUS.
import { RESTJSONErrorCodes, type RESTPutAPIChannelVoiceStatusJSONBody } from "discord.js";
import type { LavalinkManager, Player, Track } from "lavalink-client";
import { logger } from "../logger.ts";
import { finishWithin } from "../runtime.ts";
import { truncateText } from "./text.ts";

const MAX_STATUS_LENGTH = 500;
// The bot leaves voice only after its status is cleared, so a slow Discord must not hold it there.
const CLEAR_TIMEOUT_MS = 1000;
const NO_PERMISSION: ReadonlySet<unknown> = new Set([RESTJSONErrorCodes.MissingAccess, RESTJSONErrorCodes.MissingPermissions]);

export function statusText({ title, author }: Pick<Track["info"], "title" | "author">): string {
  const song = title.toLowerCase().includes(author.toLowerCase()) ? title : `${title} - ${author}`;
  return truncateText(`🎵 ${song}`, MAX_STATUS_LENGTH);
}

function lacksPermission(error: unknown): boolean {
  return error instanceof Error && "code" in error && NO_PERMISSION.has(error.code);
}

interface StatusRest {
  put(path: `/${string}`, options: { body: RESTPutAPIChannelVoiceStatusJSONBody }): Promise<unknown>;
}

class VoiceStatus {
  // The channel that shows a status, by guild.
  readonly #channels = new Map<string, string>();
  // The last clear, by guild.
  readonly #clears = new Map<string, Promise<unknown>>();
  readonly #warned = new Set<string>();

  constructor(private readonly rest: StatusRest) {}

  // Never rejects. Also waits for a clear that is already on its way.
  async clear(guildId: string): Promise<void> {
    const channelId = this.#channels.get(guildId);
    if (channelId) {
      this.#channels.delete(guildId);
      const request = this.#put(channelId, null).catch((error: unknown) => {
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
    this.#put(channelId, statusText(track.info)).catch((error: unknown) => this.#report(guildId, error));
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
// shortcut: a song queued while this waits is lost with the player, make new requests wait for it if that is ever reported.
function clearBeforeLeaving(player: Player, status: VoiceStatus): void {
  const disconnect = player.disconnect.bind(player);
  player.disconnect = async (force) => {
    await status.clear(player.guildId);
    return disconnect(force);
  };
}

export function showVoiceStatus(manager: LavalinkManager, rest: StatusRest): void {
  const status = new VoiceStatus(rest);
  manager.on("playerCreate", (player) => clearBeforeLeaving(player, status));
  manager.on("trackStart", (player, track) => {
    // Its status is already cleared, and nothing would clear this one.
    if (player.getData("internal_destroystatus") !== true) status.show(player.guildId, player.voiceChannelId, track);
  });
  manager.on("playerMove", (player, _from, channelId) => status.show(player.guildId, channelId, player.queue.current));
  manager.on("queueEnd", (player) => void status.clear(player.guildId));
}
