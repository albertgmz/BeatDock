// The bot's own icons: uploaded to its Discord application once, then used on its buttons.
import type { ClientApplication, ComponentEmojiResolvable } from "discord.js";
import { logger } from "../logger.ts";
import back from "./icons/back.png" with { type: "file" };
import cancel from "./icons/cancel.png" with { type: "file" };
import clear from "./icons/clear.png" with { type: "file" };
import first from "./icons/first.png" with { type: "file" };
import last from "./icons/last.png" with { type: "file" };
import loop from "./icons/loop.png" with { type: "file" };
import loopOne from "./icons/loopone.png" with { type: "file" };
import next from "./icons/next.png" with { type: "file" };
import pause from "./icons/pause.png" with { type: "file" };
import play from "./icons/play.png" with { type: "file" };
import previous from "./icons/previous.png" with { type: "file" };
import queue from "./icons/queue.png" with { type: "file" };
import shuffle from "./icons/shuffle.png" with { type: "file" };
import skip from "./icons/skip.png" with { type: "file" };
import stop from "./icons/stop.png" with { type: "file" };

// The emoji shows until the icon is uploaded, and when Discord refuses it.
const ICONS = {
  back: { file: back, emoji: "⏮️" },
  play: { file: play, emoji: "▶️" },
  pause: { file: pause, emoji: "⏸️" },
  skip: { file: skip, emoji: "⏭️" },
  stop: { file: stop, emoji: "⏹️" },
  shuffle: { file: shuffle, emoji: "🔀" },
  loop: { file: loop, emoji: "🔁" },
  loopone: { file: loopOne, emoji: "🔂" },
  queue: { file: queue, emoji: "📜" },
  clear: { file: clear, emoji: "🗑️" },
  first: { file: first, emoji: "⏮️" },
  previous: { file: previous, emoji: "◀️" },
  next: { file: next, emoji: "▶️" },
  last: { file: last, emoji: "⏭️" },
  cancel: { file: cancel, emoji: "❌" },
};
export type IconName = keyof typeof ICONS;

// Raise the number when the drawings change, so the new ones are uploaded.
const PREFIX = "beatdock2_";

interface Emoji {
  id: string;
  name: string | null;
}

export interface EmojiStore {
  fetch(): Promise<ReadonlyMap<string, Emoji>>;
  create(options: { name: string; attachment: Buffer }): Promise<Emoji>;
}

const uploaded = new Map<IconName, { id: string; name: string }>();

export const icon = (name: IconName): ComponentEmojiResolvable => uploaded.get(name) ?? ICONS[name].emoji;

// Back to normal emojis, for tests.
export const forgetIcons = (): void => uploaded.clear();

// Never rejects: the buttons work without the icons.
export async function loadIcons(emojis: EmojiStore): Promise<void> {
  try {
    const existing = new Map([...(await emojis.fetch()).values()].map((emoji) => [emoji.name, emoji.id]));
    for (const key of Object.keys(ICONS) as IconName[]) {
      const name = `${PREFIX}${key}`;
      const id = existing.get(name) ?? (await emojis.create({ name, attachment: await readIcon(key) })).id;
      uploaded.set(key, { id, name });
    }
  } catch (error) {
    logger.warn(`Could not load the button icons, normal emojis are used instead: ${error instanceof Error ? error.message : String(error)}`);
  }
}

const readIcon = async (name: IconName): Promise<Buffer> => Buffer.from(await Bun.file(ICONS[name].file).arrayBuffer());

export const iconStore = ({ emojis }: ClientApplication): EmojiStore => ({
  fetch: () => emojis.fetch(),
  create: (options) => emojis.create(options),
});
