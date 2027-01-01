// Interaction guards: pure decisions plus thin wrappers that answer the user.
import { type APIInteractionGuildMember, type GuildMember, MessageFlags, PermissionFlagsBits, RESTJSONErrorCodes } from "discord.js";
import type { Player } from "lavalink-client";
import type { Config } from "../config.ts";
import type { MessageKey } from "../i18n.ts";
import type { Lavalink } from "../lavalink/manager.ts";
import { logger } from "../logger.ts";
import type { Translate } from "./text.ts";

interface EphemeralReply {
  content: string;
  flags: MessageFlags.Ephemeral;
}

export interface Repliable {
  deferred: boolean;
  replied: boolean;
  reply(options: EphemeralReply): Promise<unknown>;
  followUp(options: EphemeralReply): Promise<unknown>;
}

// GuildMember (cached guild) or APIInteractionGuildMember (raw guild).
export interface MemberRoles {
  roles: readonly string[] | { cache: { keys(): Iterable<string> } };
}

export interface PermissionSubject {
  memberPermissions: { has(permission: bigint): boolean } | null;
  member: MemberRoles | null;
}

export function isExpiredInteraction(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === RESTJSONErrorCodes.UnknownInteraction;
}

export function replyEphemeral(interaction: Repliable, content: string): Promise<unknown> {
  const options: EphemeralReply = { content, flags: MessageFlags.Ephemeral };
  return interaction.deferred || interaction.replied ? interaction.followUp(options) : interaction.reply(options);
}

// Admins always; everyone when ALLOWED_ROLES is empty; otherwise one of the listed roles.
export function isPermitted(member: { isAdmin: boolean; roleIds: readonly string[] }, allowedRoles: readonly string[]): boolean {
  if (member.isAdmin || allowedRoles.length === 0) return true;
  return member.roleIds.some((id) => allowedRoles.includes(id));
}

export function memberRoleIds(member: MemberRoles | null): string[] {
  if (!member) return [];
  return "cache" in member.roles ? [...member.roles.cache.keys()] : [...member.roles];
}

export function isAllowed({ member, memberPermissions }: PermissionSubject, allowedRoles: readonly string[]): boolean {
  const isAdmin = memberPermissions?.has(PermissionFlagsBits.Administrator) === true;
  return isPermitted({ isAdmin, roleIds: memberRoleIds(member) }, allowedRoles);
}

export async function checkPermission(
  interaction: PermissionSubject & Repliable,
  ctx: { t: Translate; config: Pick<Config, "allowedRoles"> },
): Promise<boolean> {
  if (isAllowed(interaction, ctx.config.allowedRoles)) return true;
  await interaction.reply({ content: ctx.t("NO_PERMISSION"), flags: MessageFlags.Ephemeral }).catch((error: unknown) => {
    if (isExpiredInteraction(error)) logger.warn("Interaction expired while checking permissions");
  });
  return false;
}

// Admin commands are hidden from non-administrators by default, but a server can change that; this check cannot be.
export async function requireAdmin(interaction: Pick<PermissionSubject, "memberPermissions"> & Repliable, t: Translate): Promise<boolean> {
  if (interaction.memberPermissions?.has(PermissionFlagsBits.Administrator) === true) return true;
  await replyEphemeral(interaction, t("STATUS_ADMIN_ONLY")).catch(() => {});
  return false;
}

export function playerRefusal(check: {
  available: boolean;
  player: { queue: { tracks: readonly unknown[] } } | undefined;
  requireQueue?: boolean;
}): MessageKey | undefined {
  if (!check.available) return "LAVALINK_UNAVAILABLE";
  if (!check.player) return "NOTHING_PLAYING";
  if (check.requireQueue && check.player.queue.tracks.length === 0) return "QUEUE_EMPTY";
  return undefined;
}

export function sameVoiceRefusal(memberChannelId: string | null, playerChannelId: string | null): MessageKey | undefined {
  return memberChannelId && memberChannelId === playerChannelId ? undefined : "NOT_IN_VOICE";
}

export function memberVoiceChannelId(member: GuildMember | APIInteractionGuildMember | null): string | null {
  return member && "voice" in member ? member.voice.channelId : null;
}

// Replies with the refusal and returns undefined, or returns the guild's player.
export async function requirePlayer(
  interaction: Repliable & { guildId: string | null },
  ctx: { t: Translate; lavalink: Pick<Lavalink, "manager" | "isAvailable"> },
  { requireQueue = false } = {},
): Promise<Player | undefined> {
  const player = interaction.guildId ? ctx.lavalink.manager.getPlayer(interaction.guildId) : undefined;
  const refusal = playerRefusal({ available: ctx.lavalink.isAvailable(), player, requireQueue });
  if (!refusal) return player;
  await replyEphemeral(interaction, ctx.t(refusal)).catch(() => {});
  return undefined;
}

export async function requireSameVoice(
  interaction: Repliable & { member: GuildMember | APIInteractionGuildMember | null },
  player: Pick<Player, "voiceChannelId">,
  ctx: { t: Translate },
): Promise<boolean> {
  const refusal = sameVoiceRefusal(memberVoiceChannelId(interaction.member), player.voiceChannelId);
  if (!refusal) return true;
  await replyEphemeral(interaction, ctx.t(refusal)).catch(() => {});
  return false;
}

export function lavalinkErrorKey(error: unknown): MessageKey {
  const message = error instanceof Error ? error.message : "";
  if ((error instanceof Error && error.name === "TimeoutError") || /aborted due to timeout/i.test(message)) return "LAVALINK_TIMEOUT";
  if (/No available Node|Unable to connect/.test(message)) return "LAVALINK_UNAVAILABLE";
  return "GENERIC_ERROR";
}

export async function replyLavalinkError(
  interaction: Repliable & { editReply(options: { content: string }): Promise<unknown> },
  error: unknown,
  ctx: { t: Translate },
): Promise<void> {
  const content = ctx.t(lavalinkErrorKey(error));
  try {
    if (interaction.deferred || interaction.replied) await interaction.editReply({ content });
    else await interaction.reply({ content, flags: MessageFlags.Ephemeral });
  } catch (replyError) {
    if (isExpiredInteraction(replyError)) logger.warn("Interaction expired while handling Lavalink error");
    else logger.error("Failed to send error response:", replyError);
  }
}
