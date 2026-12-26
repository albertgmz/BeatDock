// The search box, and the voice channel that the next song of a server without the bot goes to.
import type { ChannelView } from "./data.js";
import { byId } from "./dom.js";

export interface PlayProps {
  guildId: string | null;
  needsChannel: boolean;
  // Null while they load.
  channels: ChannelView[] | null;
}

export interface PlayHandlers {
  onIncomplete(): void;
  // Resolves to whether the bot took the song.
  onPlay(guildId: string, body: Record<string, unknown>): Promise<boolean>;
}

export interface PlayForm {
  render(props: PlayProps): void;
  choose(guildId: string, channelId: string): void;
  // Where the next song of the shown server goes, while the bot is in no channel of it.
  channel(): ChannelView | undefined;
  reset(): void;
}

// Without a choice, the song goes where the people are.
export function chooseChannel(channels: readonly ChannelView[], saved: string | undefined): ChannelView | undefined {
  const usable = channels.filter((channel) => channel.joinable);
  const busiest = Math.max(...usable.map((channel) => channel.listeners));
  return usable.find((channel) => channel.id === saved) ?? usable.find((channel) => channel.listeners === busiest);
}

export function createPlayForm(handlers: PlayHandlers): PlayForm {
  const query = byId<HTMLInputElement>("query-input");
  const chosen = new Map<string, string>();
  let props: PlayProps = { guildId: null, needsChannel: false, channels: null };
  let busy = false;

  function channel(): ChannelView | undefined {
    const { guildId, needsChannel, channels } = props;
    return guildId !== null && needsChannel ? chooseChannel(channels ?? [], chosen.get(guildId)) : undefined;
  }

  function submit(event: Event): void {
    event.preventDefault();
    if (busy) return;
    const { guildId, needsChannel } = props;
    const text = query.value.trim();
    const channelId = channel()?.id;
    if (guildId === null || !text || (needsChannel && !channelId)) return handlers.onIncomplete();
    const next = byId<HTMLInputElement>("next-input").checked;
    busy = true;
    void handlers.onPlay(guildId, channelId ? { query: text, next, channelId } : { query: text, next }).then((taken) => {
      busy = false;
      if (taken) query.value = "";
    });
  }

  byId("play-form").addEventListener("submit", submit);
  return {
    render(next) {
      props = next;
    },
    choose: (guildId, channelId) => void chosen.set(guildId, channelId),
    channel,
    reset() {
      chosen.clear();
      query.value = "";
    },
  };
}
