import { afterEach, describe, expect, jest, spyOn, test } from "bun:test";
import { type LookupAddress, promises as dns } from "node:dns";
import { isSafeExternalHost, normalizeHost } from "./network.ts";

const PUBLIC_IP = "142.250.184.206";

// spyOn's types only see lookup's last overload, not the { all: true } one the guard calls.
function resolveTo(...addresses: string[]) {
  const entries: LookupAddress[] = addresses.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));
  return spyOn(dns, "lookup").mockImplementation(((): Promise<LookupAddress | LookupAddress[]> => Promise.resolve(entries)) as typeof dns.lookup);
}

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe("normalizeHost", () => {
  test("trims, strips brackets and the trailing dot, lowercases", () => {
    expect(normalizeHost("  [::1] ")).toBe("::1");
    expect(normalizeHost("YouTube.COM.")).toBe("youtube.com");
  });
});

describe("isSafeExternalHost with IP literals", () => {
  test.each([
    "127.0.0.1",
    "0.0.0.0",
    "10.1.2.3",
    "100.64.0.1",
    "169.254.169.254",
    "172.16.0.1",
    "172.31.255.255",
    "192.0.0.1",
    "192.0.2.1",
    "192.168.1.1",
    "198.18.0.1",
    "198.51.100.1",
    "203.0.113.1",
    "224.0.0.1",
    "255.255.255.255",
    "::",
    "::1",
    "[::1]",
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "fc00::1",
    "fd12:3456::1",
    "fe80::1",
    "ff02::1",
    "0:0:0:0:0:0:0:0",
    "0:0:0:0:0:0:0:1",
    "0::1",
    "::127.0.0.1",
    "::10.0.0.1",
    "::ffff:169.254.169.254",
    "0:0:0:0:0:ffff:7f00:1",
    "::ffff:0:7f00:1",
    "::ffff:0:127.0.0.1",
    "100::1",
    "2001:2::1",
    "64:ff9b::7f00:1",
    "64:ff9b::a9fe:a9fe",
    "64:ff9b::192.168.0.1",
    "64:ff9b:1::808:808",
    "2002:7f00:1::",
    "2002:c0a8:101::1",
    "2001::1",
    "2001:0:4136:e378:8000:63bf:3fff:fdd2",
    "2001:db8::1",
    "fe80::1%eth0",
    "febf::1",
    "fec0::1",
    "ff0e::1",
  ])("blocks %s without a DNS lookup", async (host) => {
    const lookup = resolveTo(PUBLIC_IP);
    expect(await isSafeExternalHost(host)).toBe(false);
    expect(lookup).not.toHaveBeenCalled();
  });
});

describe("isSafeExternalHost with IP literals", () => {
  test.each(["8.8.8.8", "172.32.0.1", "2001:4860:4860::8888", "::8.8.8.8", "::ffff:8.8.8.8", "::ffff:0:808:808", "64:ff9b::808:808", "2002:808:808::1", "2001:4860::1"])("allows public %s", async (host) => {
    const lookup = resolveTo(PUBLIC_IP);
    expect(await isSafeExternalHost(host)).toBe(true);
    expect(lookup).not.toHaveBeenCalled();
  });
});

describe("isSafeExternalHost with hostnames", () => {
  test.each([
    "localhost",
    "lavalink",
    "LAVALINK.",
    "app.localhost",
    "printer.local",
    "metadata.google.internal",
    "nas.lan",
    "router.home",
    "intranet.corp",
  ])("blocks internal name %s without a DNS lookup", async (host) => {
    const lookup = resolveTo(PUBLIC_IP);
    expect(await isSafeExternalHost(host)).toBe(false);
    expect(lookup).not.toHaveBeenCalled();
  });

  test.each(["", "-bad.example.com", "a..b.com", "user@example.com", "a b.com", "x".repeat(64) + ".com", "under_score.com"])(
    "rejects invalid hostname %p",
    async (host) => {
      resolveTo(PUBLIC_IP);
      expect(await isSafeExternalHost(host)).toBe(false);
    },
  );

  test("allows a public name when every resolved address is public", async () => {
    const lookup = resolveTo(PUBLIC_IP, "2a00:1450:4003::200e");
    expect(await isSafeExternalHost("YouTube.com.")).toBe(true);
    expect(lookup).toHaveBeenCalledWith("youtube.com", { all: true, verbatim: true });
  });

  test("blocks a name that resolves to any private address", async () => {
    resolveTo(PUBLIC_IP, "10.0.0.5");
    expect(await isSafeExternalHost("rebind.example.com")).toBe(false);
  });

  test.each(["1::2::3", "::ffff:1.2.3", "fe80::1.2.3.4.5", "not-an-ip"])("blocks a name that resolves to the unparseable address %p", async (address) => {
    resolveTo(address);
    expect(await isSafeExternalHost("odd.example.com")).toBe(false);
  });

  test("blocks a name that resolves to nothing", async () => {
    resolveTo();
    expect(await isSafeExternalHost("empty.example.com")).toBe(false);
  });

  test("propagates a DNS failure to the caller", async () => {
    spyOn(dns, "lookup").mockRejectedValue(new Error("ENOTFOUND"));
    await expect(isSafeExternalHost("missing.example.com")).rejects.toThrow("ENOTFOUND");
  });

  test("gives up on DNS after 3 seconds", async () => {
    jest.useFakeTimers();
    spyOn(dns, "lookup").mockReturnValue(new Promise(() => {}));
    const result = isSafeExternalHost("slow.example.com");
    jest.advanceTimersByTime(3000);
    await expect(result).rejects.toThrow("DNS lookup timed out");
  });
});

describe("isSafeExternalHost with an allowlist", () => {
  test("an empty allowlist allows any safe host", async () => {
    resolveTo(PUBLIC_IP);
    expect(await isSafeExternalHost("node.example.com", [])).toBe(true);
  });

  test("an exact entry matches only that host", async () => {
    resolveTo(PUBLIC_IP);
    expect(await isSafeExternalHost("Node.Example.com.", ["node.example.com"])).toBe(true);
    expect(await isSafeExternalHost("other.example.com", ["node.example.com"])).toBe(false);
  });

  test("a wildcard entry matches subdomains but not the bare domain", async () => {
    resolveTo(PUBLIC_IP);
    expect(await isSafeExternalHost("a.example.com", ["*.example.com"])).toBe(true);
    expect(await isSafeExternalHost("a.b.example.com", ["*.example.com"])).toBe(true);
    expect(await isSafeExternalHost("example.com", ["*.example.com"])).toBe(false);
    expect(await isSafeExternalHost("badexample.com", ["*.example.com"])).toBe(false);
  });

  test("an allowlisted host is still blocked when it is private", async () => {
    resolveTo("192.168.0.10");
    expect(await isSafeExternalHost("node.example.com", ["node.example.com"])).toBe(false);
    expect(await isSafeExternalHost("127.0.0.1", ["127.0.0.1"])).toBe(false);
  });
});
