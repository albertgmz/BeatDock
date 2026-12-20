// Interaction stubs for playback commands and their components (Discord is a test boundary).
import {
  type APIEmbed,
  type APIInteractionGuildMember,
  type InteractionReplyOptions,
  type InteractionUpdateOptions,
  type JSONEncodable,
  MessageFlags,
} from "discord.js";
import { GUILD, VOICE } from "./playerHarness.ts";

export interface Call {
  method: "reply" | "followUp" | "update";
  options: InteractionReplyOptions | InteractionUpdateOptions;
}

export interface PlaybackStubOptions {
  customId?: string;
  values?: string[];
  level?: number;
  guildId?: string | null;
  // The member's voice channel; null is a member outside voice.
  voiceChannelId?: string | null;
}

// A raw API member with the voice state a cached GuildMember carries.
type VoiceMember = APIInteractionGuildMember & { voice: { channelId: string | null } };

function member(channelId: string | null): VoiceMember {
  return {
    user: { id: "444444444444444444", username: "tester", discriminator: "0", global_name: null, avatar: null },
    roles: [],
    joined_at: "2024-01-01T00:00:00.000Z",
    deaf: false,
    mute: false,
    flags: 0,
    permissions: "0",
    voice: { channelId },
  };
}

export function playbackStub(options: PlaybackStubOptions = {}) {
  const calls: Call[] = [];
  const record = (method: Call["method"]) => (sent: Call["options"]) => {
    calls.push({ method, options: sent });
    stub.replied = true;
    return Promise.resolve();
  };
  const stub = {
    calls,
    customId: options.customId ?? "player:skip",
    values: options.values,
    guildId: options.guildId === undefined ? GUILD : options.guildId,
    member: member(options.voiceChannelId === undefined ? VOICE : options.voiceChannelId),
    deferred: false,
    replied: false,
    options: { getInteger: () => options.level ?? 50 },
    reply: record("reply"),
    followUp: record("followUp"),
    update: record("update"),
  };
  return stub;
}

// The text of every call, in order.
export function contents(calls: readonly Call[]): (string | null | undefined)[] {
  return calls.map((call) => call.options.content);
}

export function ephemeralReply(content: string): Call {
  return { method: "reply", options: { content, flags: MessageFlags.Ephemeral } };
}

// The first embed of a reply or update, as JSON.
export function embedOf(options: Call["options"] | undefined): APIEmbed | undefined {
  const embed: JSONEncodable<APIEmbed> | APIEmbed | undefined = options?.embeds?.[0];
  return embed && "toJSON" in embed ? embed.toJSON() : embed;
}
