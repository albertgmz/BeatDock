import { describe, expect, test } from "bun:test";
import type { SourceNames, Track } from "lavalink-client";
import { type AutoplayPlayer, findAutoplayTracks, normalizeString } from "./autoplay.ts";

interface TrackOptions {
  author?: string;
  sourceName?: SourceNames;
  isrc?: string;
  isStream?: boolean;
}

function track(id: string, title: string, opts: TrackOptions = {}): Track {
  return {
    info: {
      identifier: id,
      title,
      author: opts.author ?? "Artist",
      duration: 180000,
      artworkUrl: null,
      uri: `https://www.youtube.com/watch?v=${id}`,
      sourceName: opts.sourceName ?? "youtube",
      isSeekable: true,
      isStream: opts.isStream ?? false,
      isrc: opts.isrc ?? null,
    },
    pluginInfo: {},
  };
}

type Mix = (TrackOptions & { id: string; title: string })[];

// Stands in for Lavalink: search() answers RD mix URLs with canned tracks keyed by seed id.
function makePlayer(previous: Track[], mixes: Record<string, Mix>): AutoplayPlayer & { queries: string[] } {
  const queries: string[] = [];
  return {
    queries,
    queue: { current: null, previous, tracks: [] },
    search: ({ query }) => {
      queries.push(query);
      const id = /list=RD([^&]+)/.exec(query)?.[1] ?? "";
      return Promise.resolve({ tracks: (mixes[id] ?? []).map((t) => track(t.id, t.title, t)) });
    },
  };
}

const ids = (list: { info: { identifier?: string } }[]): (string | undefined)[] => list.map((t) => t.info.identifier);
const unique = (values: unknown[]): boolean => new Set(values).size === values.length;

describe("findAutoplayTracks", () => {
  test("dedups ids/titles/isrc, excludes seed and recent, accumulates across seeds, drops non-music", async () => {
    const player = makePlayer([track("h1", "Old Song")], {
      s1: [
        { id: "s1", title: "Seed Song" },
        { id: "h1", title: "Old Song" },
        { id: "a1", title: "Alpha" },
        { id: "a2", title: "Alpha" },
        { id: "b1", title: "Beta (Live)" },
        { id: "b2", title: "Beta (Official Video)" },
        { id: "g1", title: "Eta", isrc: "ISRC0001" },
        { id: "g2", title: "Totally Different Name", isrc: "ISRC0001" },
        { id: "r1", title: "Alpha Song Reaction!" },
        { id: "c1", title: "Gamma" },
        { id: "d1", title: "Delta" },
      ],
      h1: [
        { id: "a1", title: "Alpha" },
        { id: "c1", title: "Gamma" },
        { id: "e1", title: "Epsilon" },
        { id: "f1", title: "Zeta" },
      ],
    });

    const out = await findAutoplayTracks(player, track("s1", "Seed Song"), 25);
    const outIds = ids(out);

    expect(outIds).not.toContain("s1");
    expect(outIds).not.toContain("h1");
    expect(outIds).not.toContain("r1");
    expect(unique(outIds)).toBe(true);
    expect(unique(out.map((t) => normalizeString(t.info.title)))).toBe(true);
    expect(outIds).toContain("e1");
    expect(outIds).toContain("f1");
    expect(out).toHaveLength(7);
    expect(player.queries[0]).toBe("https://www.youtube.com/watch?v=s1&list=RDs1");
  });

  test("seeds from the most recent history, which lavalink-client keeps newest-first", async () => {
    const previous = ["p1", "p2", "p3", "p4", "p5"].map((id) => track(id, `Song ${id}`));
    const player = makePlayer(previous, {});
    await findAutoplayTracks(player, track("s1", "Seed"), 25);
    expect(player.queries).toEqual([
      "https://www.youtube.com/watch?v=s1&list=RDs1",
      "https://www.youtube.com/watch?v=p1&list=RDp1",
      "https://www.youtube.com/watch?v=p2&list=RDp2",
    ]);
  });

  test("caps the batch at the target count", async () => {
    const big = Array.from({ length: 40 }, (_, i) => ({ id: `t${i}`, title: `Song ${i}` }));
    const player = makePlayer([], { seedBig: big });
    const out = await findAutoplayTracks(player, track("seedBig", "Seed"), 25);
    expect(out).toHaveLength(25);
    expect(unique(ids(out))).toBe(true);
  });
});

describe("findAutoplayTracks", () => {
  test("falls back to non-music only when nothing else is available", async () => {
    const player = makePlayer([], {
      onlyjunk: [
        { id: "x1", title: "Live Stream", isStream: true },
        { id: "x2", title: "Gameplay Highlights" },
      ],
    });
    const out = await findAutoplayTracks(player, track("onlyjunk", "Seed"), 25);
    expect(ids(out)).toEqual(["x1", "x2"]);
  });

  test("returns [] for a non-YouTube seed with no usable history", async () => {
    const player = makePlayer([], {});
    const out = await findAutoplayTracks(player, track("sp1", "Spotify Song", { sourceName: "spotify" }), 25);
    expect(out).toEqual([]);
    expect(player.queries).toEqual([]);
  });

  test("prefers song-like tracks when the batch overflows", async () => {
    const player = makePlayer([], {
      seed: [
        { id: "v1", title: "Video One" },
        { id: "m1", title: "Music One", sourceName: "youtubemusic" },
      ],
    });
    const out = await findAutoplayTracks(player, track("seed", "Seed"), 1);
    expect(ids(out)).toEqual(["m1"]);
  });

  test("a failing search yields no tracks instead of throwing", async () => {
    const player: AutoplayPlayer = {
      queue: { current: null, previous: [], tracks: [] },
      search: () => Promise.reject(new Error("node down")),
    };
    expect(await findAutoplayTracks(player, track("s1", "Seed"), 25)).toEqual([]);
  });
});

describe("normalizeString", () => {
  test("collapses common version variants", () => {
    const base = normalizeString("Blinding Lights");
    for (const variant of [
      "Blinding Lights (Official Video)",
      "Blinding Lights (Official Music Video)",
      "Blinding Lights [Lyric Video]",
      "Blinding Lights (Live)",
      "Blinding Lights - Topic",
      "Blinding Lights (sped up)",
      "Blinding Lights (feat. Someone)",
      "Blinding Lights (Remastered 2020)",
    ]) {
      expect(normalizeString(variant)).toBe(base);
    }
  });

  test("keeps distinct songs distinct", () => {
    expect(normalizeString("Video Games")).not.toBe(normalizeString("Games"));
  });
});
