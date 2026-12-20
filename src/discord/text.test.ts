import { describe, expect, test } from "bun:test";
import {
  cleanArtist,
  cleanTitle,
  escapeText,
  escapeTruncated,
  formatDuration,
  markdownLink,
  safeLinkUrl,
  splitArtistFromTitle,
  translator,
  truncateText,
} from "./text.ts";

describe("escapeText", () => {
  test("neutralises a masked link hidden in a title", () => {
    expect(escapeText("Song [Remix](https://evil.example)")).toBe("Song \\[Remix\\]\\(https://evil.example\\)");
  });

  test("escapes bold, italics, code, strikethrough and spoilers", () => {
    expect(escapeText("**b** _i_ `c` ~~s~~ ||sp||")).toBe("\\*\\*b\\*\\* \\_i\\_ \\`c\\` \\~\\~s\\~\\~ \\|\\|sp\\|\\|");
  });

  test("escapes quotes, headings and list markers at line start", () => {
    expect(escapeText("> quote")).toBe("\\> quote");
    expect(escapeText("# Heading")).toBe("\\# Heading");
    expect(escapeText("- item")).toBe("\\- item");
    expect(escapeText("1. item")).toBe("1\\. item");
  });

  test("breaks mention syntax and doubles existing backslashes", () => {
    expect(escapeText("<@123>")).toBe("<@123\\>");
    expect(escapeText("a\\b")).toBe("a\\\\b");
  });

  test("leaves plain text alone", () => {
    expect(escapeText("Daft Punk - One More Time")).toBe("Daft Punk - One More Time");
  });
});

describe("safeLinkUrl", () => {
  test("accepts http and https and percent-encodes parentheses", () => {
    expect(safeLinkUrl("https://ok.example/a(b)")).toBe("https://ok.example/a%28b%29");
    expect(safeLinkUrl("http://ok.example/")).toBe("http://ok.example/");
  });

  test("percent-encodes whitespace and angle brackets", () => {
    expect(safeLinkUrl("https://ok.example/x y>z")).toBe("https://ok.example/x%20y%3Ez");
  });

  test("rejects other schemes, garbage, non-strings and over-long URLs", () => {
    expect(safeLinkUrl("javascript:alert(1)")).toBeNull();
    expect(safeLinkUrl("ftp://ok.example/")).toBeNull();
    expect(safeLinkUrl("not a url")).toBeNull();
    expect(safeLinkUrl(undefined)).toBeNull();
    expect(safeLinkUrl(`https://ok.example/${"a".repeat(2048)}`)).toBeNull();
  });
});

describe("markdownLink", () => {
  test("escapes the label and keeps the URL inside the link", () => {
    expect(markdownLink("Title](https://evil) [x", "https://ok.example/a(b)")).toBe(
      "[Title\\]\\(https://evil) \\[x](https://ok.example/a%28b%29)",
    );
  });

  test("keeps parentheses in the label raw", () => {
    expect(markdownLink("One More Time (Radio Edit)", "https://ok.example/")).toBe("[One More Time (Radio Edit)](https://ok.example/)");
  });

  test("a link hidden in the label cannot form, even if Discord ignores backslashes there", () => {
    expect(markdownLink("[a](https://evil) *b*", "https://ok.example/")).toBe("[\\[a\\]\\(https://evil) \\*b\\*](https://ok.example/)");
  });

  test("falls back to the escaped label when the URL is not http(s)", () => {
    expect(markdownLink("*t*", "javascript:alert(1)")).toBe("\\*t\\*");
    expect(markdownLink("t", null)).toBe("t");
  });
});

describe("truncateText", () => {
  test("keeps short text, cuts long text with an ellipsis", () => {
    expect(truncateText("abc", 5)).toBe("abc");
    expect(truncateText("abcdef", 4)).toBe("abc…");
    expect(truncateText("a".repeat(31))).toBe(`${"a".repeat(29)}…`);
  });

  test("missing text reads Unknown, as in 2.x", () => {
    expect(truncateText("", 5)).toBe("Unknown");
    expect(truncateText(null, 5)).toBe("Unknown");
  });
});

describe("escapeTruncated", () => {
  test("fits the escaped text in the limit without splitting an escape", () => {
    expect(escapeTruncated("]".repeat(300), 256)).toBe(`${"\\]".repeat(127)}…`);
  });

  test("leaves text that fits untouched apart from escaping", () => {
    expect(escapeTruncated("a*b", 10)).toBe("a\\*b");
  });
});

describe("formatDuration", () => {
  test("formats minutes and hours", () => {
    expect(formatDuration(0)).toBe("0:00");
    expect(formatDuration(225_000)).toBe("3:45");
    expect(formatDuration(5_025_000)).toBe("1:23:45");
  });
});

describe("translator", () => {
  const t = translator("en");

  test("shows UNKNOWN_TITLE for a missing title", () => {
    expect(t("SONG_ADDED", null)).toBe("Added **Unknown Title** to the queue.");
    expect(translator("es")("SONG_ADDED", null)).toBe("Añadido **Título Desconocido** a la cola.");
  });

  test("escapes string arguments and keeps numbers", () => {
    expect(t("SONG_ADDED", "a*b](x)")).toBe("Added **a\\*b\\]\\(x\\)** to the queue.");
    expect(t("VOLUME_SET", 50)).toBe("🔊 Volume set to **50%**");
  });
});

describe("lyrics title cleanup (ported from 2.x)", () => {
  test("cleanTitle drops bracketed noise", () => {
    expect(cleanTitle("Song (Official Video)")).toBe("Song");
    expect(cleanTitle("Song [Lyrics] (feat. X)")).toBe("Song");
  });

  test("cleanArtist drops channel noise", () => {
    expect(cleanArtist("Artist - Topic")).toBe("Artist");
    expect(cleanArtist("ArtistVEVO")).toBe("ArtistVEVO");
    expect(cleanArtist("Artist Official Channel")).toBe("Artist");
  });

  test("splitArtistFromTitle splits on a dash", () => {
    expect(splitArtistFromTitle("Daft Punk - One More Time", "x")).toEqual({ title: "One More Time", artist: "Daft Punk" });
    expect(splitArtistFromTitle("One More Time", "Daft Punk")).toEqual({ title: "One More Time", artist: "Daft Punk" });
  });
});
