// The search box, with the voice channel for the first song of a server where the bot is not in voice.
import type { ChannelView } from "./data.js";
import { byId, setText } from "./dom.js";
import { element, type Translate } from "./shared.js";

export interface PlayProps {
  guildId: string | null;
  needsChannel: boolean;
  // Null while they load.
  channels: ChannelView[] | null;
}

export interface PlayHandlers {
  t: Translate;
  onIncomplete(): void;
  // Resolves to whether the bot took the song.
  onPlay(guildId: string, body: Record<string, unknown>): Promise<boolean>;
}

export interface PlayForm {
  render(props: PlayProps): void;
  reset(): void;
}

export function chooseChannel(channels: readonly ChannelView[], saved: string | undefined): string {
  const usable = channels.filter((channel) => channel.joinable);
  return (usable.find((channel) => channel.id === saved) ?? usable[0])?.id ?? "";
}

function optionLabel(channel: ChannelView, t: Translate): string {
  const label = `${channel.name} (${t("PANEL_VOICE_LISTENERS", channel.listeners)})`;
  if (channel.joinable) return label;
  return `${label}, ${t(channel.full ? "PANEL_VOICE_FULL" : "PANEL_VOICE_NO_PERMISSION")}`;
}

function buildOption(value: string, text: string, disabled: boolean): HTMLOptionElement {
  const option = element("option", undefined, text);
  option.value = value;
  option.disabled = disabled;
  return option;
}

export function createPlayForm(handlers: PlayHandlers): PlayForm {
  const { t } = handlers;
  const select = byId<HTMLSelectElement>("channel-select");
  const query = byId<HTMLInputElement>("query-input");
  const chosen = new Map<string, string>();
  let props: PlayProps = { guildId: null, needsChannel: false, channels: null };
  let busy = false;

  function renderChannels(guildId: string, channels: ChannelView[] | null): void {
    const value = chooseChannel(channels ?? [], chosen.get(guildId));
    const options = channels?.map((channel) => buildOption(channel.id, optionLabel(channel, t), !channel.joinable)) ?? [];
    if (value === "") options.unshift(buildOption("", t(channels ? "PANEL_VOICE_NONE" : "PANEL_VOICE_LOADING"), true));
    // A list that is open closes when its options change.
    const look = options.map((option) => `${option.value} ${option.text} ${option.disabled}`).join("\n");
    if (select.dataset.look !== look) select.replaceChildren(...options);
    select.dataset.look = look;
    select.value = value;
    select.disabled = value === "";
  }

  function submit(event: Event): void {
    event.preventDefault();
    if (busy) return;
    const { guildId, needsChannel } = props;
    const text = query.value.trim();
    const channelId = needsChannel ? select.value : "";
    if (guildId === null || !text || (needsChannel && !channelId)) return handlers.onIncomplete();
    const next = byId<HTMLInputElement>("next-input").checked;
    busy = true;
    void handlers.onPlay(guildId, channelId ? { query: text, next, channelId } : { query: text, next }).then((taken) => {
      busy = false;
      if (taken) query.value = "";
    });
  }

  byId("play-form").addEventListener("submit", submit);
  select.addEventListener("change", () => {
    if (props.guildId !== null) chosen.set(props.guildId, select.value);
  });
  return {
    render(next) {
      props = next;
      byId("channel-row").hidden = next.guildId === null || !next.needsChannel;
      setText(byId("channel-hint"), t("PANEL_PLAY_JOIN_HINT"));
      if (next.guildId !== null) renderChannels(next.guildId, next.channels);
    },
    reset() {
      chosen.clear();
      query.value = "";
    },
  };
}
