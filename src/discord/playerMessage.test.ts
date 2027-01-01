import { describe, expect, test } from "bun:test";
import type { Track } from "lavalink-client";
import { buildPlayerButtons, buildPlayerEmbed, type PlayerView } from "./playerMessage.ts";
import { translator } from "./text.ts";

const t = translator("en");

function track(overrides: Partial<Track["info"]> = {}, extra: Partial<Track> = {}): Track {
  return {
    info: {
      identifier: "id",
      title: "One More Time",
      author: "Daft Punk",
      duration: 225_000,
      artworkUrl: "https://img.example/a.jpg",
      uri: "https://www.youtube.com/watch?v=id",
      sourceName: "youtube",
      isSeekable: true,
      isStream: false,
      isrc: null,
      ...overrides,
    },
    pluginInfo: {},
    ...extra,
  };
}

const view: PlayerView = { volume: 80, paused: false, repeatMode: "off", queue: { tracks: [1, 2] } };

function render(player: PlayerView, current: Track, autoplay = false) {
  return buildPlayerEmbed(player, current, { t, autoplay }).toJSON();
}

describe("buildPlayerEmbed", () => {
  test("matches the 2.x layout", () => {
    const embed = render(view, track());
    expect(embed.color).toBe(0x0099ff);
    expect(embed.title).toBe("🎵 Music Player");
    expect(embed.description).toBe("**Now playing:**\n[One More Time](https://www.youtube.com/watch?v=id)");
    expect(embed.thumbnail).toEqual({ url: "https://img.example/a.jpg" });
    expect(embed.fields).toEqual([
      { name: "👤 Artist", value: "Daft Punk", inline: true },
      { name: "⏱️ Duration", value: "3:45", inline: true },
      { name: "🎵 In queue", value: "2 songs", inline: true },
    ]);
    expect(embed.footer).toEqual({ text: "Volume: 80%" });
    expect(embed.timestamp).toBeString();
  });

  test("escapes markdown and masked links in the title and the artist", () => {
    const embed = render(view, track({ title: "x](https://evil.example) *b* `c`", author: "__a__ > q" }));
    expect(embed.description).toBe(
      "**Now playing:**\n[x\\]\\(https://evil.example) \\*b\\* \\`c\\`](https://www.youtube.com/watch?v=id)",
    );
    expect(embed.fields?.[0]?.value).toBe("\\_\\_a\\_\\_ \\> q");
  });

  test("shows parentheses in the linked title without backslashes", () => {
    const embed = render(view, track({ title: "One More Time (Radio Edit)" }));
    expect(embed.description).toBe("**Now playing:**\n[One More Time (Radio Edit)](https://www.youtube.com/watch?v=id)");
  });

  test("links only http(s) URIs and drops a bad artwork URL", () => {
    const embed = render(view, track({ uri: "javascript:alert(1)", artworkUrl: "file:///etc/passwd" }));
    expect(embed.description).toBe("**Now playing:**\nOne More Time");
    expect(embed.thumbnail).toBeUndefined();
  });

  test("keeps very long titles and artists inside Discord limits", () => {
    const embed = render(view, track({ title: "]".repeat(5000), author: "*".repeat(5000) }));
    expect(embed.description?.length).toBeLessThanOrEqual(4096);
    expect(embed.fields?.[0]?.value.length).toBeLessThanOrEqual(1024);
  });

  test("missing title and author", () => {
    const embed = render(view, track({ title: "", author: "" }));
    expect(embed.description).toContain("[Unknown Title](");
    expect(embed.fields?.[0]?.value).toBe("Unknown");
  });

  test("shows who added the track, or autoplay", () => {
    expect(render(view, track({}, { requester: { id: "42" } })).fields?.[3]).toEqual({
      name: "👤 Added by",
      value: "<@42>",
      inline: true,
    });
    expect(render(view, track({}, { requester: { id: "42" }, userData: { autoplay: 1 } })).fields?.[3]?.value).toBe(
      "📻 Autoplay",
    );
    expect(render(view, track({}, { requester: { id: "<@&1>" } })).fields).toHaveLength(3);
  });

  test("footer shows loop and autoplay", () => {
    expect(render({ ...view, repeatMode: "track" }, track()).footer?.text).toBe("Volume: 80% | 🔂 Track");
    expect(render({ ...view, repeatMode: "queue" }, track(), true).footer?.text).toBe("Volume: 80% | 🔁 Queue | 📻 Autoplay");
  });
});

describe("buildPlayerButtons", () => {
  const ids = (player: PlayerView) =>
    buildPlayerButtons(player).map((row) => row.toJSON().components.map((button) => ("custom_id" in button ? button.custom_id : "")));

  test("same custom ids as 2.x", () => {
    expect(ids(view)).toEqual([
      ["player:back", "player:playpause", "player:skip", "player:stop"],
      ["player:shuffle", "player:loop", "player:queue", "player:clear"],
    ]);
  });

  test("play/pause and loop reflect the player", () => {
    const [first, second] = buildPlayerButtons({ ...view, paused: true, repeatMode: "queue" }).map((row) => row.toJSON());
    expect(first?.components[1]).toMatchObject({ emoji: { name: "▶️" } });
    expect(second?.components[1]).toMatchObject({ emoji: { name: "🔁" }, style: 3 });
    const [, one] = buildPlayerButtons({ ...view, repeatMode: "track" }).map((row) => row.toJSON());
    expect(one?.components[1]).toMatchObject({ emoji: { name: "🔂" }, style: 3 });
  });
});
