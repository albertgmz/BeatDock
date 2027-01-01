import { afterEach, beforeEach, describe, expect, jest, spyOn, test } from "bun:test";
import { type LookupAddress, promises as dns } from "node:dns";
import { checkPlaybackQuery, checkSearchQuery, normalizePlaybackQuery } from "./query.ts";

const PUBLIC_IP = "142.250.184.206";

// spyOn's types only see lookup's last overload, not the { all: true } one the guard calls.
function resolveTo(address: string) {
  const entries: LookupAddress[] = [{ address, family: 4 }];
  return spyOn(dns, "lookup").mockImplementation(((): Promise<LookupAddress | LookupAddress[]> => Promise.resolve(entries)) as typeof dns.lookup);
}

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe("normalizePlaybackQuery", () => {
  test.each([
    [
      "youtube.com/watch?v=nsks6I5IE2U&list=RDnsks6I5IE2U&start_radio=1",
      "https://youtube.com/watch?v=nsks6I5IE2U&list=RDnsks6I5IE2U&start_radio=1",
    ],
    ["www.youtube.com/watch?v=abc", "https://www.youtube.com/watch?v=abc"],
    ["music.youtube.com/watch?v=abc", "https://music.youtube.com/watch?v=abc"],
    ["youtu.be/abc", "https://youtu.be/abc"],
    ["  youtu.be/abc  ", "https://youtu.be/abc"],
    ["https://youtube.com/watch?v=abc", "https://youtube.com/watch?v=abc"],
    ["http://example.com/a", "http://example.com/a"],
    ["Rooney - Iron Man Armored Adventures Theme", "Rooney - Iron Man Armored Adventures Theme"],
    ["AC/DC", "AC/DC"],
    ["beatles", "beatles"],
    ["youtube.com", "youtube.com"],
    ["ytsearch:youtube.com/x", "ytsearch:youtube.com/x"],
    ["play youtube.com/x", "play youtube.com/x"],
  ])("%p becomes %p", (input, expected) => {
    expect(normalizePlaybackQuery(input)).toBe(expected);
  });
});

describe("checkPlaybackQuery allows", () => {
  beforeEach(() => {
    resolveTo(PUBLIC_IP);
  });

  test.each([
    "Rooney - Iron Man",
    "AC/DC",
    "ytsearch:never gonna give you up",
    "ytmsearch:daft punk",
    "scsearch:lofi beats",
    "ytsearch:https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    "ytsearch:never gonna",
    "Artist: Song",
    "Re:Zero opening",
    "youtube music: daft punk",
    "spotify:track:4uLU6hMCjMI75M1A2tKUQC",
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    "https://youtu.be/dQw4w9WgXcQ",
    "https://music.youtube.com/watch?v=dQw4w9WgXcQ",
    "https://soundcloud.com/artist/track",
  ])("%p unchanged", async (raw) => {
    expect(await checkPlaybackQuery(raw)).toEqual({ ok: true, query: raw });
  });

  test("plain text never touches DNS", async () => {
    const lookup = spyOn(dns, "lookup");
    await checkPlaybackQuery("Rooney - Iron Man");
    expect(lookup).not.toHaveBeenCalled();
  });

  test("a link pasted without a scheme, with https:// added", async () => {
    expect(await checkPlaybackQuery("  youtube.com/watch?v=abc ")).toEqual({
      ok: true,
      query: "https://youtube.com/watch?v=abc",
    });
  });
});

// Registers the hook in the describe that calls it.
function resolvePublicByDefault(): void {
  beforeEach(() => {
    resolveTo(PUBLIC_IP);
  });
}

describe("checkPlaybackQuery refuses", () => {
  resolvePublicByDefault();

  test.each([
    "http://localhost",
    "http://localhost:2333/v4/info",
    "localhost/v4/info",
    "http://127.0.0.1:2333",
    "127.0.0.1:2333",
    "http://169.254.169.254/latest/meta-data/",
    "http://10.0.0.1/",
    "http://172.16.0.1/",
    "http://192.168.1.1/",
    "192.168.1.1",
    "http://[::1]:2333/",
    "[::1]:2333",
    "http://[::ffff:127.0.0.1]/",
    "http://[::ffff:0:7f00:1]/",
    "http://[fe80::1]/",
    "http://[::127.0.0.1]/",
    "http://[64:ff9b::a9fe:a9fe]/",
    "http://[0:0:0:0:0:0:0:1]/",
    "http://lavalink:2333",
    "lavalink.local/x",
    "http://2130706433/",
    "http://0x7f000001/",
    "http://0177.0.0.1/",
    "http://0x7f.1/",
    "file:///etc/passwd",
    "javascript:alert(1)",
    "data:text/plain,hi",
    "ftp://example.com/song.mp3",
    "gopher://example.com/",
    "http:",
    "play this http://127.0.0.1:2333 please",
    "<http://127.0.0.1>",
  ])("%p", async (raw) => {
    expect(await checkPlaybackQuery(raw)).toEqual({ ok: false, reason: "QUERY_NOT_ALLOWED" });
  });

  test("a public name that resolves to a private address", async () => {
    jest.restoreAllMocks();
    resolveTo("10.0.0.7");
    expect(await checkPlaybackQuery("https://rebind.example.com/a")).toEqual({
      ok: false,
      reason: "QUERY_NOT_ALLOWED",
    });
  });

  test("a host whose DNS lookup fails", async () => {
    jest.restoreAllMocks();
    spyOn(dns, "lookup").mockRejectedValue(new Error("ENOTFOUND"));
    expect(await checkPlaybackQuery("https://missing.example.com/a")).toEqual({
      ok: false,
      reason: "QUERY_NOT_ALLOWED",
    });
  });
});

describe("checkPlaybackQuery refuses", () => {
  resolvePublicByDefault();

  test("when validation takes longer than 2.5 seconds", async () => {
    jest.restoreAllMocks();
    jest.useFakeTimers();
    spyOn(dns, "lookup").mockReturnValue(new Promise(() => {}));
    const result = checkPlaybackQuery("https://slow.example.com/a");
    jest.advanceTimersByTime(2500);
    expect(await result).toEqual({ ok: false, reason: "QUERY_NOT_ALLOWED" });
  });

  test.each(["", "   "])("empty query %p", async (raw) => {
    expect(await checkPlaybackQuery(raw)).toEqual({ ok: false, reason: "SEARCH_EMPTY_QUERY" });
  });
});

describe("checkSearchQuery", () => {
  beforeEach(() => {
    resolveTo(PUBLIC_IP);
  });

  test("allows a query of exactly 200 characters", async () => {
    const raw = "a".repeat(200);
    expect(await checkSearchQuery(raw)).toEqual({ ok: true, query: raw });
  });

  test("refuses a query over 200 characters", async () => {
    expect(await checkSearchQuery("a".repeat(201))).toEqual({ ok: false, reason: "SEARCH_QUERY_TOO_LONG" });
  });

  test("refuses an empty query before checking length", async () => {
    expect(await checkSearchQuery(" ".repeat(201))).toEqual({ ok: false, reason: "SEARCH_EMPTY_QUERY" });
  });

  test("applies the playback guard", async () => {
    expect(await checkSearchQuery("http://127.0.0.1:2333")).toEqual({ ok: false, reason: "QUERY_NOT_ALLOWED" });
  });
});

// lavalink-client strips a source prefix and hands Lavalink the bare address.
describe("an address behind a prefix", () => {
  resolvePublicByDefault();

  test.each([
    "ytsearch:http://127.0.0.1:9/a.mp3",
    "YTSEARCH:HTTP://127.0.0.1",
    // U+212A, the Kelvin sign: lavalink-client lowercases it to a plain k.
    "lin\u212A:http://127.0.0.1:2333/x",
    "link:http://10.0.0.5:8080/x",
    "uri:http://[::1]/x",
    "sp:http://192.168.1.1/",
    "yt:link:Uri:http://10.0.0.5/",
    "ytsearch: http://169.254.169.254/",
    "youtube music:http://127.0.0.1/",
    "link:127.0.0.1:2333",
    "link:[::1]:2333",
    "link:http://2130706433/",
    "link:http://0x7f000001/",
    "link:<http://127.0.0.1>",
    "link:file:///etc/passwd",
    "ytsearch:play http://127.0.0.1/x now",
    "icy://127.0.0.1:2333/",
    "link:icy://10.0.0.1/",
  ])("%p is refused like the address alone", async (raw) => {
    expect(await checkPlaybackQuery(raw)).toEqual({ ok: false, reason: "QUERY_NOT_ALLOWED" });
  });
});
