import { afterEach, describe, expect, test } from "bun:test";
import { type PlayerHarness, startPlayerHarness } from "../testing/playerHarness.ts";
import { ephemeralReply, playbackStub } from "../testing/playbackStubs.ts";
import { moveCommand, parsePosition, queueEditCommands, removeCommand, seekCommand } from "./queueEdit.ts";

let harness: PlayerHarness | undefined;

afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

// The fake tracks last 3 minutes.
async function start(titles = ["Now", "A", "B", "C"], options?: { idle?: boolean }): Promise<PlayerHarness> {
  harness = await startPlayerHarness(titles, options);
  return harness;
}

function slash(values: Record<string, number | string> = {}, guildId?: string) {
  const options = { getInteger: (name: string) => Number(values[name]), getString: (name: string) => String(values[name]) };
  return Object.assign(playbackStub({ guildId }), { options });
}

const queued = (h: PlayerHarness) => h.player.queue.tracks.map((track) => track.info.title);
const patches = (h: PlayerHarness) => h.fake.requests.filter((request) => request.method === "PATCH").length;

async function seekTo(h: PlayerHarness, position: string) {
  const interaction = slash({ position });
  await seekCommand.execute(interaction, h.ctx);
  return interaction.calls;
}

describe("/remove", () => {
  test("takes out only the song with that number", async () => {
    const h = await start();
    const interaction = slash({ position: 2 });
    await removeCommand.execute(interaction, h.ctx);
    expect(interaction.calls).toEqual([ephemeralReply("🗑️ Removed **B** from the queue.")]);
    expect(queued(h)).toEqual(["A", "C"]);
    expect(h.player.queue.current?.info.title).toBe("Now");
  });

  test("works while autoplay is on, and escapes the title", async () => {
    const h = await start(["Now", "@everyone **x**", "B"]);
    h.ctx.state.setAutoplay(h.player.guildId, true);
    const interaction = slash({ position: 1 });
    await removeCommand.execute(interaction, h.ctx);
    expect(interaction.calls).toEqual([ephemeralReply("🗑️ Removed **@everyone \\*\\*x\\*\\*** from the queue.")]);
    expect(queued(h)).toEqual(["B"]);
  });

  test("a number past the queue changes nothing, and an empty queue says so", async () => {
    const h = await start(["Now", "A"]);
    const past = slash({ position: 2 });
    await removeCommand.execute(past, h.ctx);
    expect(past.calls).toEqual([ephemeralReply("❌ Pick a position from 1 to 1.")]);
    expect(queued(h)).toEqual(["A"]);

    await removeCommand.execute(slash({ position: 1 }), h.ctx);
    const empty = slash({ position: 1 });
    await removeCommand.execute(empty, h.ctx);
    expect(empty.calls).toEqual([ephemeralReply(h.ctx.t("QUEUE_EMPTY"))]);
  });
});

describe("/move", () => {
  test("moves a song up, down and nowhere, keeping the rest in order", async () => {
    const h = await start(["Now", "A", "B", "C", "D"]);
    const up = slash({ from: 3, to: 1 });
    await moveCommand.execute(up, h.ctx);
    expect(up.calls).toEqual([ephemeralReply("↕️ Moved **C** to position 1.")]);
    expect(queued(h)).toEqual(["C", "A", "B", "D"]);
    await moveCommand.execute(slash({ from: 1, to: 4 }), h.ctx);
    expect(queued(h)).toEqual(["A", "B", "D", "C"]);
    await moveCommand.execute(slash({ from: 2, to: 2 }), h.ctx);
    expect(queued(h)).toEqual(["A", "B", "D", "C"]);
  });

  test("refuses either number when it is past the queue", async () => {
    const h = await start(["Now", "A", "B"]);
    for (const places of [{ from: 3, to: 1 }, { from: 1, to: 3 }]) {
      const interaction = slash(places);
      await moveCommand.execute(interaction, h.ctx);
      expect(interaction.calls).toEqual([ephemeralReply("❌ Pick a position from 1 to 2.")]);
    }
    expect(queued(h)).toEqual(["A", "B"]);
  });
});

describe("parsePosition", () => {
  test("reads clock times, seconds and units", () => {
    const times = { "1:30": 90, " 01:05 ": 65, "0:00": 0, "90:00": 5400, "1:02:03": 3723, "90": 90, "0": 0, "1m30s": 90, "1M 30S": 90, "2m": 120, "45s": 45, "1h2m3s": 3723 };
    for (const [text, seconds] of Object.entries(times)) expect({ text, ms: parsePosition(text) }).toEqual({ text, ms: seconds * 1000 });
  });

  test("refuses anything else", () => {
    for (const text of ["", " ", "abc", "-5", "1.5", "1:5", "1:60", "1:75:00", ":30", "1:", "1:2:3:4", "30s1m", "m"]) {
      expect({ text, ms: parsePosition(text) }).toEqual({ text, ms: undefined });
    }
  });
});

describe("/seek", () => {
  test("moves the song there", async () => {
    const h = await start();
    expect(await seekTo(h, "1:30")).toEqual([ephemeralReply(h.ctx.t("SEEKED"))]);
    expect(h.player.lastPosition).toBe(90_000);
  });

  test("a time it cannot read, or at or past the end, leaves the song alone", async () => {
    const h = await start();
    const sent = patches(h);
    expect(await seekTo(h, "soon")).toEqual([ephemeralReply(h.ctx.t("SEEK_INVALID"))]);
    expect(await seekTo(h, "3:00")).toEqual([ephemeralReply("❌ This song is only **3:00** long.")]);
    expect(await seekTo(h, "9:00")).toEqual([ephemeralReply("❌ This song is only **3:00** long.")]);
    expect(patches(h)).toBe(sent);
  });

  test("refuses a live stream and a song that cannot seek", async () => {
    const h = await start();
    const info = h.player.queue.current?.info;
    for (const flags of [{ isStream: true }, { isStream: false, isSeekable: false }]) {
      Object.assign(info ?? {}, flags);
      expect(await seekTo(h, "9:00")).toEqual([ephemeralReply(h.ctx.t("SEEK_UNAVAILABLE"))]);
    }
  });

  test("an idle player answers NOTHING_PLAYING", async () => {
    const h = await start(["Now"], { idle: true });
    expect(await seekTo(h, "1:30")).toEqual([ephemeralReply(h.ctx.t("NOTHING_PLAYING"))]);
  });
});

test("all three answer NOTHING_PLAYING in a guild without a player", async () => {
  const h = await start();
  expect(queueEditCommands.map((command) => command.data.name)).toEqual(["remove", "move", "seek"]);
  for (const command of [removeCommand, moveCommand, seekCommand]) {
    const interaction = slash({ position: 1, from: 1, to: 2 }, "999999999999999999");
    await command.execute(interaction, h.ctx);
    expect(interaction.calls).toEqual([ephemeralReply(h.ctx.t("NOTHING_PLAYING"))]);
  }
});
