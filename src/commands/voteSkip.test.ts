import { afterEach, describe, expect, test } from "bun:test";
import type { GuildMember } from "discord.js";
import { handlePlayerButton } from "../interactions/player.ts";
import { handleQueueComponent } from "../interactions/queue.ts";
import { type PlayerHarness, startPlayerHarness, VOICE, waitUntil } from "../testing/playerHarness.ts";
import { ephemeralReply, playbackStub } from "../testing/playbackStubs.ts";
import { playback } from "./playback.ts";
import { seekCommand } from "./queueEdit.ts";
import { resetVotesOnStart, votesNeeded } from "./voteSkip.ts";

// The harness queues every song for this user.
const REQUESTER = "444444444444444444";
const [ANN, BOB, CAT, DAN] = ["1", "2", "3", "4"] as const;

let harness: PlayerHarness | undefined;

afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

async function start(titles = ["Song A", "Song B", "Song C"], voteSkip = true): Promise<PlayerHarness> {
  harness = await startPlayerHarness(titles);
  harness.ctx.config.voteSkip = voteSkip;
  resetVotesOnStart(harness.ctx.lavalink.manager);
  return harness;
}

// A member in a voice channel with these people and one music bot.
function memberOf(userId: string, people: readonly string[], channelId = VOICE): GuildMember {
  const users = [...people.map((id) => ({ id, bot: false })), { id: "99", bot: true }];
  const members = new Map(users.map((user) => [user.id, { user }]));
  return { user: { id: userId }, voice: { channelId, channel: { members } } } as unknown as GuildMember;
}

interface PressOptions {
  admin?: boolean;
  button?: boolean;
  action?: "skip" | "stop" | "back";
  channelId?: string;
}

function interactionOf(member: GuildMember, admin: boolean, customId: string) {
  return Object.assign(playbackStub({ customId, values: ["1:1"] }), { member, memberPermissions: { has: () => admin } });
}

async function press(h: PlayerHarness, userId: string, people: readonly string[], options: PressOptions = {}) {
  const { admin = false, button = false, action = "skip", channelId } = options;
  const interaction = interactionOf(memberOf(userId, people, channelId), admin, `player:${action}`);
  await (button ? handlePlayerButton(interaction, h.ctx) : playback[action].execute(interaction, h.ctx));
  return interaction.calls;
}

const current = (h: PlayerHarness) => h.fake.players.get(h.player.guildId)?.track?.info.title;
const playing = (h: PlayerHarness, title: string) => waitUntil(() => h.player.queue.current?.info.title === title && current(h) === title);
const skipped = (h: PlayerHarness) => [ephemeralReply(h.ctx.t("SONG_SKIPPED"))];
const stopped = (h: PlayerHarness) => [ephemeralReply(h.ctx.t("STOPPED_PLAYBACK"))];
const alive = (h: PlayerHarness) => h.ctx.lavalink.manager.getPlayer(h.player.guildId) !== undefined;

// Holds every skip back until released, so presses can land while one is on its way.
function holdSkips(h: PlayerHarness) {
  const skip = h.player.skip.bind(h.player);
  const gate = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  const held = { count: 0, entered: entered.promise, release: () => gate.resolve() };
  h.player.skip = async (...args) => {
    held.count++;
    entered.resolve();
    await gate.promise;
    return skip(...args);
  };
  return held;
}

test("half of the listeners is enough", () => {
  expect([0, 1, 2, 3, 4, 5, 10].map(votesNeeded)).toEqual([1, 1, 1, 2, 2, 3, 5]);
});

test("with the option off, anyone skips at once", async () => {
  const h = await start(undefined, false);
  expect(await press(h, ANN, [ANN, BOB, CAT, DAN], { channelId: "555" })).toEqual(skipped(h));
  await playing(h, "Song B");
});

describe("skipping", () => {
  test("one or two listeners skip at once", async () => {
    const h = await start();
    expect(await press(h, ANN, [ANN, BOB])).toEqual(skipped(h));
    await playing(h, "Song B");
  });

  test("more listeners vote: the first vote is public and pings nobody, a second person skips", async () => {
    const h = await start();
    const people = [ANN, BOB, CAT, DAN];
    const content = "🗳️ <@1> wants to skip **Song A**: 1 of 2 votes. Press ⏭️ or use `/skip` to agree.";
    expect(await press(h, ANN, people)).toEqual([{ method: "reply", options: { content, allowedMentions: { parse: [] } } }]);
    expect(await press(h, ANN, people)).toEqual([ephemeralReply("🗳️ You already voted: 1 of 2 votes.")]);
    expect(current(h)).toBe("Song A");
    // The button and the command count together.
    expect(await press(h, BOB, people, { button: true })).toEqual(skipped(h));
    await playing(h, "Song B");
  });

  test("votes do not carry over to the next song", async () => {
    const h = await start();
    const people = [ANN, BOB, CAT];
    await press(h, ANN, people);
    await press(h, CAT, people, { admin: true });
    await playing(h, "Song B");
    const [call] = await press(h, BOB, people);
    expect(call?.options.content).toContain("**Song B**: 1 of 2 votes");
  });

  test("the vote of someone who left does not count", async () => {
    const h = await start();
    await press(h, ANN, [ANN, BOB, CAT, DAN]);
    const [call] = await press(h, BOB, [BOB, CAT, DAN]);
    expect(call?.options.content).toContain("1 of 2 votes");
    expect(current(h)).toBe("Song A");
  });

  test("someone outside the bot's channel cannot vote or skip, not even an administrator", async () => {
    const h = await start();
    for (const action of ["skip", "stop", "back"] as const) {
      expect(await press(h, ANN, [ANN], { action, admin: true, channelId: "555" })).toEqual([ephemeralReply(h.ctx.t("NOT_IN_VOICE"))]);
    }
    expect(current(h)).toBe("Song A");
    expect(alive(h)).toBe(true);
  });

  test("administrators and whoever added the song skip alone", async () => {
    const h = await start();
    const people = [ANN, BOB, CAT, REQUESTER];
    expect(await press(h, ANN, people, { admin: true })).toEqual(skipped(h));
    await playing(h, "Song B");
    expect(await press(h, REQUESTER, people)).toEqual(skipped(h));
    await playing(h, "Song C");
  });

});

describe("songs and presses", () => {
  test("an autoplay song belongs to nobody", async () => {
    const h = await start();
    const track = h.player.queue.current;
    if (!track) throw new Error("nothing playing");
    track.userData = { ...track.userData, autoplay: 1 };
    const [call] = await press(h, REQUESTER, [ANN, BOB, REQUESTER]);
    expect(call?.options.content).toContain("1 of 2 votes");
  });

  test("with nothing to skip to there is no vote", async () => {
    const h = await start(["Song A"]);
    expect(await press(h, ANN, [ANN, BOB, CAT])).toEqual([ephemeralReply(h.ctx.t("QUEUE_EMPTY"))]);
  });

  test("a looped song starts without its old votes", async () => {
    const h = await start();
    const people = [ANN, BOB, CAT];
    await h.player.setRepeatMode("track");
    await press(h, ANN, people);
    const restarted = new Promise((resolve) => h.ctx.lavalink.manager.once("trackStart", resolve));
    const remote = h.fake.players.get(h.player.guildId);
    const track = remote?.track;
    // Lavalink holds no track once one has finished.
    if (remote) remote.track = null;
    h.fake.sendEvent({ op: "event", type: "TrackEndEvent", guildId: h.player.guildId, track, reason: "finished" });
    await restarted;
    const [call] = await press(h, BOB, people);
    expect(call?.options.content).toContain("**Song A**: 1 of 2 votes");
  });

  test("presses while a skip is on its way get its result and skip one song", async () => {
    const h = await start();
    const held = holdSkips(h);
    const people = [ANN, BOB, CAT, DAN];
    await press(h, ANN, people);
    const answers = Promise.all([press(h, BOB, people), press(h, CAT, people), press(h, DAN, people, { admin: true })]);
    await held.entered;
    held.release();
    expect(await answers).toEqual([skipped(h), skipped(h), skipped(h)]);
    expect(held.count).toBe(1);
  });
});

describe("stopping", () => {
  test("needs its own votes, apart from the skip votes", async () => {
    const h = await start();
    const people = [ANN, BOB, CAT];
    await press(h, ANN, people);
    const [call] = await press(h, BOB, people, { action: "stop" });
    expect(call?.options.content).toBe("🗳️ <@2> wants to stop the music during **Song A**: 1 of 2 votes. Press ⏹️ or use `/stop` to agree.");
    expect(alive(h)).toBe(true);
    expect(await press(h, CAT, people, { action: "stop", button: true })).toEqual(stopped(h));
    expect(alive(h)).toBe(false);
  });

  test("the last song can be voted out too, and an administrator stops alone", async () => {
    const h = await start(["Song A"]);
    const people = [ANN, BOB, CAT];
    expect((await press(h, ANN, people, { action: "stop" }))[0]?.options.content).toContain("1 of 2 votes");
    expect(await press(h, DAN, [...people, DAN], { action: "stop", admin: true })).toEqual(stopped(h));
  });

  test("a stop pressed together with the last vote to skip stops the music", async () => {
    const h = await start();
    const people = [ANN, BOB, CAT, DAN];
    await press(h, ANN, people);
    const skipping = press(h, BOB, people);
    const stopping = press(h, DAN, people, { action: "stop", admin: true });
    expect(await skipping).toEqual(skipped(h));
    expect(await stopping).toEqual(stopped(h));
    expect(alive(h)).toBe(false);
  });

  test("a stop pressed together with the last vote to skip still needs its own votes", async () => {
    const h = await start();
    const people = [ANN, BOB, CAT, DAN];
    await press(h, ANN, people);
    const skipping = press(h, BOB, people);
    const [call] = await press(h, CAT, people, { action: "stop" });
    expect(call?.options.content).toContain("1 of 2 votes");
    expect(await skipping).toEqual(skipped(h));
    await playing(h, "Song B");
  });

  test("a stop pressed during a skip stops the music", async () => {
    const h = await start();
    const held = holdSkips(h);
    const skipping = press(h, ANN, [ANN], { button: true });
    await held.entered;
    const stopping = press(h, ANN, [ANN], { action: "stop" });
    held.release();
    expect(await stopping).toEqual(stopped(h));
    await skipping;
    expect(alive(h)).toBe(false);
  });
});

describe("ways around the vote", () => {
  async function pressButton(h: PlayerHarness, action: string, people: readonly string[]) {
    const interaction = interactionOf(memberOf(ANN, people), false, `player:${action}`);
    await handlePlayerButton(interaction, h.ctx);
    return interaction.calls[0]?.options.content;
  }

  test("jumping in the queue is refused where a skip needs votes", async () => {
    const h = await start();
    const refused = interactionOf(memberOf(ANN, [ANN, BOB, CAT]), false, "queue:select");
    await handleQueueComponent(refused, h.ctx);
    expect(refused.calls).toEqual([ephemeralReply(h.ctx.t("VOTE_REQUIRED"))]);
    expect(h.player.queue.tracks).toHaveLength(2);
    await handleQueueComponent(interactionOf(memberOf(ANN, [ANN, BOB]), false, "queue:select"), h.ctx);
    await playing(h, "Song C");
  });

  test("/seek is refused where a skip needs votes, and free for whoever added the song", async () => {
    const h = await start();
    const seekAs = async (userId: string) => {
      const view = interactionOf(memberOf(userId, [userId, BOB, CAT]), false, "");
      const interaction = Object.assign(view, { options: { getString: () => "0:01" } });
      await seekCommand.execute(interaction, h.ctx);
      return interaction.calls;
    };
    expect(await seekAs(ANN)).toEqual([ephemeralReply(h.ctx.t("VOTE_REQUIRED"))]);
    expect(await seekAs(REQUESTER)).not.toEqual([ephemeralReply(h.ctx.t("VOTE_REQUIRED"))]);
  });

  test("going back needs the right to skip alone, by command or button", async () => {
    const h = await start();
    expect(await press(h, ANN, [ANN, BOB, CAT], { action: "back" })).toEqual([ephemeralReply(h.ctx.t("VOTE_REQUIRED"))]);
    expect(await pressButton(h, "back", [ANN, BOB, CAT])).toBe(h.ctx.t("VOTE_REQUIRED"));
    expect(await pressButton(h, "back", [ANN, BOB])).toBe(h.ctx.t("NO_PREVIOUS_SONG"));
  });
});
