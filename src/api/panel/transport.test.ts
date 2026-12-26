import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { GuildView, PlayerView } from "./shared.js";
import { createTransport } from "./transport.js";

const GUILD: GuildView = { id: "g1", name: "Guild", playing: true, iconUrl: null, voiceChannelId: "v1" };
const PLAYER: PlayerView = {
  voiceChannelId: "v1",
  playing: true,
  paused: true,
  volume: 80,
  loop: "off",
  autoplay: false,
  waiting: false,
  positionMs: 10_000,
  track: null,
  queueLength: 0,
};
const uriOf = (title: string): string => `https://example.com/${title}`;

// The browser is the boundary: just what the bar reads and writes of an element.
class FakeElement extends EventTarget {
  value = "";
  max = "";
  title = "";
  textContent = "";
  disabled = false;
  readonly dataset: Record<string, string> = {};
  readonly style = { setProperty: () => undefined };
  readonly querySelectorAll = () => [];
  readonly replaceChildren = () => undefined;
}

// Timers run when the test says so.
class FakeWindow extends EventTarget {
  readonly #timers = new Map<number, () => void>();
  #id = 0;
  readonly setTimeout = (run: () => void): number => {
    this.#timers.set(++this.#id, run);
    return this.#id;
  };
  readonly clearTimeout = (id: number | undefined): void => {
    if (id !== undefined) this.#timers.delete(id);
  };

  async runTimers(): Promise<void> {
    const due = [...this.#timers.values()];
    this.#timers.clear();
    for (const run of due) run();
    await Bun.sleep(0);
  }
}

const page = { document: globalThis.document, window: globalThis.window };
let elements: Map<string, FakeElement>;
let browser: FakeWindow;

function elementOf(id: string): FakeElement {
  const node = elements.get(id) ?? new FakeElement();
  elements.set(id, node);
  return node;
}

beforeEach(() => {
  elements = new Map();
  browser = new FakeWindow();
  Object.assign(globalThis, { document: { getElementById: elementOf, activeElement: null }, window: browser });
});

afterEach(() => {
  Object.assign(globalThis, page);
});

function setup(answer: { ok: boolean } = { ok: true }) {
  const sent: unknown[] = [];
  const transport = createTransport(
    (key) => key,
    (guildId, action, body) => {
      sent.push([guildId, action, body]);
      return Promise.resolve(answer);
    },
  );
  const bar = elementOf("progress");
  // What the panel does with each answer of the bot.
  const poll = (title: string, positionMs: number, fetchedAt = Date.now()): void => {
    const track = { title, author: null, uri: uriOf(title), source: null, durationMs: 180_000, isStream: false, requesterId: null, artworkUrl: null };
    transport.render({ guild: GUILD, player: { ...PLAYER, positionMs, track }, fetchedAt, place: "" });
  };
  const drag = (position: number): void => {
    bar.value = String(position);
    bar.dispatchEvent(new Event("input"));
  };
  const release = (): void => {
    bar.dispatchEvent(new Event("change"));
    browser.dispatchEvent(new Event("pointerup"));
  };
  poll("a", 10_000);
  return { transport, bar, sent, poll, drag, release, shown: () => elementOf("bar-position").textContent };
}

const seekTo = (positionMs: number, title = "a") => ["g1", "seek", { positionMs, trackUri: uriOf(title) }];

describe("the progress bar", () => {
  test("shows the point under the finger, and moves the song there once it is let go", async () => {
    const { bar, sent, drag, release, shown } = setup();
    expect([bar.value, shown()]).toEqual(["10000", "0:10"]);
    drag(60_000);
    drag(90_000);
    await browser.runTimers();
    expect(shown()).toBe("1:30");
    expect(sent).toEqual([]);
    release();
    await browser.runTimers();
    expect(sent).toEqual([seekTo(90_000)]);
  });

  test("several arrow keys in a row are one move, to the last point", async () => {
    const { sent, drag, release } = setup();
    for (const position of [15_000, 20_000, 25_000]) {
      drag(position);
      release();
    }
    await browser.runTimers();
    expect(sent).toEqual([seekTo(25_000)]);
  });

  test("letting go where it was taken moves nothing", async () => {
    const { bar, sent, drag } = setup();
    drag(90_000);
    browser.dispatchEvent(new Event("pointerup"));
    await browser.runTimers();
    expect(sent).toEqual([]);
    expect(bar.value).toBe("10000");
  });
});

describe("the progress bar and the answers of the bot", () => {
  test("a poll during a drag does not take the point away", async () => {
    const { bar, sent, poll, drag, release, shown } = setup();
    drag(90_000);
    poll("a", 12_000);
    expect([bar.value, shown()]).toEqual(["90000", "1:30"]);
    release();
    await browser.runTimers();
    expect(sent).toEqual([seekTo(90_000)]);
  });

  test("the point stays until an answer fetched after the move", async () => {
    const { bar, poll, drag, release } = setup();
    drag(90_000);
    release();
    const before = Date.now() - 1;
    await browser.runTimers();
    poll("a", 12_000, before);
    expect(bar.value).toBe("90000");
    poll("a", 91_000, Date.now() + 1);
    expect(bar.value).toBe("91000");
  });

  test("a song that changes during the drag is left alone, and the bar goes back to it", async () => {
    const { bar, sent, poll, drag, release } = setup();
    drag(90_000);
    poll("b", 1000);
    drag(95_000);
    release();
    await browser.runTimers();
    expect(sent).toEqual([]);
    expect(bar.value).toBe("1000");
  });

  test("a song that changes after the release takes the bar at once", () => {
    const { bar, poll, drag, release } = setup();
    drag(90_000);
    release();
    poll("b", 1000);
    expect(bar.value).toBe("1000");
  });

  test("a move the bot refuses puts the bar back", async () => {
    const { bar, drag, release } = setup({ ok: false });
    drag(90_000);
    release();
    await browser.runTimers();
    expect(bar.value).toBe("10000");
  });
});
