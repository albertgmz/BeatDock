import type { Channel, ChannelType, Client } from "discord.js";
import type { BotContext } from "../discord/context.ts";
import type { PlayerMessages } from "../discord/playerMessage.ts";
import type { HistoryStore } from "../history/store.ts";
import type { Lavalink } from "../lavalink/manager.ts";
import type { PotRefresher } from "../lavalink/potRefresher.ts";
import type { GuildSettingsStore } from "../settings/store.ts";

// What the API reads from somebody in a voice channel. discord.js sets voice.deaf when either they or the server deafened them.
export interface ApiMember {
  id: string;
  displayName: string;
  user: { bot: boolean };
  voice: { deaf: boolean | null };
  displayAvatarURL(options: { size: 64; forceStatic: true }): string;
}

// What the API reads from a voice channel. discord.js works out viewable, joinable, speakable and full from the bot's permissions.
export interface ApiVoiceChannel {
  type: ChannelType.GuildVoice;
  id: string;
  name: string;
  rawPosition: number;
  parent: { rawPosition: number } | null;
  viewable: boolean;
  joinable: boolean;
  speakable: boolean;
  full: boolean;
  members: ReadonlyMap<string, ApiMember>;
}

export type ApiStageChannel = Pick<ApiVoiceChannel, "id" | "name" | "members"> & { type: ChannelType.GuildStageVoice };

export type ApiChannel = ApiVoiceChannel | ApiStageChannel | { type: Exclude<ChannelType, ChannelType.GuildVoice | ChannelType.GuildStageVoice>; id: string };

export interface ApiGuild {
  id: string;
  name: string;
  memberCount: number;
  iconURL(options: { size: 64 }): string | null;
  channels: { cache: ReadonlyMap<string, ApiChannel> };
  // Rejects for somebody who is not in the guild.
  members: { fetch(id: string): Promise<ApiMember> };
}

// What the API reads from the bot. The bot's empty-channel timer needs t, emptyChannelDestroyMs and the player message calls.
export type ApiContext = Pick<BotContext, "state" | "lifecycle" | "t"> & {
  config: Pick<BotContext["config"], "token" | "defaultLanguage" | "defaultVolume" | "autoplayTargetCount" | "emptyChannelDestroyMs" | "lavalink" | "publicNodeHostAllowlist">;
  lavalink: Pick<Lavalink, "manager" | "isAvailable">;
  history: Pick<HistoryStore, "list" | "stats">;
  settings: Pick<GuildSettingsStore, "get">;
  potRefresher: Pick<PotRefresher, "status">;
  playerMessages: Pick<PlayerMessages, "has" | "update" | "send" | "sendToPlayerChannel" | "delete">;
  client: {
    guilds: { cache: ReadonlyMap<string, ApiGuild> };
    channels: { fetch(id: string): Promise<Channel | null> };
    user: Client["user"];
    uptime: number | null;
    ws: { ping: number };
  };
};

// The name the bot has in Discord right now; BeatDock until Discord has sent its user.
export const botName = (ctx: Pick<ApiContext, "client">): string => ctx.client.user?.username ?? "BeatDock";
