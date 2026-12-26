import { PermissionFlagsBits, PermissionsBitField } from "discord.js";

const REQUIRED_PERMISSIONS = new PermissionsBitField([
  PermissionFlagsBits.SendMessages,
  PermissionFlagsBits.EmbedLinks,
  PermissionFlagsBits.Connect,
  PermissionFlagsBits.Speak,
  PermissionFlagsBits.ManageMessages,
  PermissionFlagsBits.ReadMessageHistory,
  PermissionFlagsBits.SetVoiceChannelStatus,
]);

export function inviteUrl(clientId: string): string {
  return `https://discord.com/oauth2/authorize?client_id=${clientId}&permissions=${REQUIRED_PERMISSIONS.bitfield}&scope=bot%20applications.commands`;
}
