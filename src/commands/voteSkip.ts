// Votes to skip or stop (VOTE_SKIP), by command or button: with 3 or more listeners, half of them must agree.
// Administrators and whoever added the current song decide alone. The web API and MCP do not come through here.
import { type APIInteractionGuildMember, type GuildMember, PermissionFlagsBits } from "discord.js";
import type { LavalinkManager, Player } from "lavalink-client";
import { replyEphemeral, requireSameVoice } from "../discord/guards.ts";
import { requesterId } from "../discord/playerMessage.ts";
import type { MessageKey } from "../i18n.ts";
import { type ActionResult, back, skip } from "../player/actions.ts";
import { type PlaybackContext, type PlaybackView, type PlayerAction, resultText, stopPlayback } from "./playbackContext.ts";

export interface VoteView extends PlaybackView {
  member: GuildMember | APIInteractionGuildMember | null;
  memberPermissions?: { has(permission: bigint): boolean } | null;
}

type Ballot = "skip" | "stop";

interface Votes {
  song: string;
  voters: Record<Ballot, Set<string>>;
}

const VOTE_KEYS = { skip: "SKIP_VOTE", stop: "STOP_VOTE" } as const satisfies Record<Ballot, MessageKey>;
const ACTIONS: Record<Ballot, PlayerAction> = { skip, stop: stopPlayback };

const votes = new WeakMap<Player, Votes>();
// The skip or stop Lavalink is still working on: a press meanwhile gets its result, not a second one.
const running = new WeakMap<Player, { ballot: Ballot; work: Promise<ActionResult> }>();

export const votesNeeded = (listeners: number): number => Math.max(1, Math.ceil(listeners / 2));

const forgetVotes = (player: Player): boolean => votes.delete(player);

// A looped song, or the same one queued twice, starts without the votes of its last play.
export function resetVotesOnStart(manager: LavalinkManager): void {
  manager.on("trackStart", forgetVotes);
}

// The people in the member's voice channel, deafened ones included. The caller has checked that it is the bot's.
function listenerIds(member: VoteView["member"]): string[] {
  const channel = member && "voice" in member ? member.voice.channel : null;
  return channel ? [...channel.members.values()].filter(({ user }) => !user.bot).map(({ user }) => user.id) : [];
}

function votersFor(player: Player, ballot: Ballot): Set<string> {
  const { current } = player.queue;
  const song = current?.encoded ?? current?.info.identifier ?? "";
  let entry = votes.get(player);
  if (entry?.song !== song) {
    entry = { song, voters: { skip: new Set(), stop: new Set() } };
    votes.set(player, entry);
  }
  return entry.voters[ballot];
}

interface Voter {
  userId: string;
  listeners: string[];
}

// Undefined: this member decides alone.
function voterOf(interaction: VoteView, player: Player): Voter | undefined {
  const userId = interaction.member?.user.id;
  const listeners = listenerIds(interaction.member);
  const track = player.queue.current;
  if (!userId || !track || votesNeeded(listeners.length) === 1) return undefined;
  if (interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) return undefined;
  // Autoplay picks belong to nobody.
  const own = !track.userData?.autoplay && requesterId(track.requester) === userId;
  return own ? undefined : { userId, listeners };
}

// Adds the vote and says how it stands; true once there are enough.
async function castVote(
  interaction: VoteView,
  ctx: PlaybackContext,
  { player, ballot, voter }: { player: Player; ballot: Ballot; voter: Voter },
): Promise<boolean> {
  const { userId, listeners } = voter;
  const voters = votersFor(player, ballot);
  const repeated = voters.has(userId);
  voters.add(userId);
  // Votes of people who left do not count.
  const count = listeners.filter((id) => voters.has(id)).length;
  const needed = votesNeeded(listeners.length);
  if (count >= needed) return true;
  if (repeated) {
    await replyEphemeral(interaction, ctx.t("ALREADY_VOTED", count, needed));
    return false;
  }
  // Public, so the others know there is a vote; it pings nobody.
  const text = ctx.t(VOTE_KEYS[ballot], player.queue.current?.info.title || null, count, needed);
  await interaction.reply({ content: `🗳️ <@${userId}> ${text}`, allowedMentions: { parse: [] } });
  return false;
}

async function runOnce(player: Player, ctx: PlaybackContext, ballot: Ballot): Promise<ActionResult> {
  const work = ACTIONS[ballot](player, ctx);
  running.set(player, { ballot, work });
  try {
    const result = await work;
    if (result.ok) forgetVotes(player);
    return result;
  } finally {
    running.delete(player);
  }
}

// A stop is not answered by a skip that is still running: it waits for it, then stops.
async function skipDone(player: Player): Promise<void> {
  const other = running.get(player);
  if (other?.ballot === "skip") await other.work.catch(() => {});
}

// What another vote already started, if its result is enough here: a skip's is not, for a stop.
function shared(player: Player, ballot: Ballot): Promise<ActionResult> | undefined {
  const other = running.get(player);
  return ballot === "stop" && other?.ballot === "skip" ? undefined : other?.work;
}

async function runOrJoin(player: Player, ctx: PlaybackContext, ballot: Ballot): Promise<ActionResult> {
  const work = shared(player, ballot);
  if (work) return work;
  if (!running.has(player)) return runOnce(player, ctx, ballot);
  await skipDone(player);
  return runOrJoin(player, ctx, ballot);
}

// Counts the press; returns the result once it is enough, or undefined after answering the vote.
async function tally(interaction: VoteView, player: Player, ctx: PlaybackContext, ballot: Ballot): Promise<ActionResult | undefined> {
  if (ballot === "stop") await skipDone(player);
  if (!shared(player, ballot)) {
    // Without a next song, skip() refuses by itself.
    const hasNext = player.queue.tracks.length > 0 || ctx.state.isAutoplay(player.guildId);
    const voter = ballot === "stop" || hasNext ? voterOf(interaction, player) : undefined;
    if (voter && !(await castVote(interaction, ctx, { player, ballot, voter }))) return undefined;
  }
  return runOrJoin(player, ctx, ballot);
}

async function replyBallot(interaction: VoteView, player: Player, ctx: PlaybackContext, ballot: Ballot): Promise<void> {
  if (ctx.config.voteSkip && !(await requireSameVoice(interaction, player, ctx))) return;
  const result = await (ctx.config.voteSkip ? tally(interaction, player, ctx, ballot) : ACTIONS[ballot](player, ctx));
  if (result) await replyEphemeral(interaction, resultText(ctx.t, result));
}

export const replySkip = (interaction: VoteView, player: Player, ctx: PlaybackContext): Promise<void> =>
  replyBallot(interaction, player, ctx, "skip");
export const replyStop = (interaction: VoteView, player: Player, ctx: PlaybackContext): Promise<void> =>
  replyBallot(interaction, player, ctx, "stop");

// For jumping in the queue and going back, which end the current song without a vote. True when it was refused.
export async function refuseWithoutVote(interaction: VoteView, player: Player, ctx: PlaybackContext): Promise<boolean> {
  if (!ctx.config.voteSkip) return false;
  if (!(await requireSameVoice(interaction, player, ctx))) return true;
  if (!voterOf(interaction, player)) return false;
  await replyEphemeral(interaction, ctx.t("VOTE_REQUIRED"));
  return true;
}

export async function replyBack(interaction: VoteView, player: Player, ctx: PlaybackContext): Promise<void> {
  if (await refuseWithoutVote(interaction, player, ctx)) return;
  await replyEphemeral(interaction, resultText(ctx.t, await back(player, ctx)));
}
