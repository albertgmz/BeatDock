import { promises as dns } from "node:dns";
import { isIP } from "node:net";

const DNS_LOOKUP_TIMEOUT_MS = 3000;
const BLOCKED_HOST_SUFFIXES = [".localhost", ".local", ".internal", ".lan", ".home", ".corp"];

const BLOCKED_IPV4_RANGES: readonly (readonly [string, number])[] = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
];

export function normalizeHost(host: string): string {
  return host.trim().replace(/^\[(.*)\]$/, "$1").replace(/\.$/, "").toLowerCase();
}

function isHostAllowedByAllowlist(host: string, allowlist: readonly string[]): boolean {
  if (allowlist.length === 0) return true;
  return allowlist.some((entry) => {
    if (!entry.startsWith("*.")) return host === entry;
    const suffix = entry.slice(1);
    return host.endsWith(suffix) && host !== suffix.slice(1);
  });
}

// Callers only pass addresses that isIP already accepted as IPv4.
function ipv4ToInt(address: string): number {
  return address.split(".").reduce((acc, part) => ((acc << 8) + Number(part)) >>> 0, 0);
}

function isBlockedIPv4(address: string): boolean {
  const value = ipv4ToInt(address);
  return BLOCKED_IPV4_RANGES.some(([base, bits]) => {
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    return (value & mask) === (ipv4ToInt(base) & mask);
  });
}

// Prefixes are written as leading hextets; the rest of the address is zero.
type IPv6Range = readonly [prefix: readonly number[], bits: number];

const BLOCKED_IPV6_RANGES: readonly IPv6Range[] = [
  [[0x64, 0xff9b, 0x1], 48], // local-use NAT64: the embedded IPv4 position is operator-defined, so block it all
  [[0x100], 64], // discard-only
  [[0x2001, 0x2], 48], // benchmarking
  [[0x2001, 0x0], 32], // Teredo
  [[0x2001, 0xdb8], 32], // documentation
  [[0xfc00], 7], // unique local
  [[0xfe80], 10], // link-local
  [[0xfec0], 10], // site-local
  [[0xff00], 8], // multicast
];

// The third field is the hextet where the embedded IPv4 address starts.
const IPV4_EMBEDDING_RANGES: readonly (readonly [...IPv6Range, number])[] = [
  [[], 96, 6], // IPv4-compatible; also covers :: and ::1 through 0.0.0.0/8
  [[0, 0, 0, 0, 0, 0xffff], 96, 6], // IPv4-mapped
  [[0, 0, 0, 0, 0xffff, 0], 96, 6], // IPv4-translated
  [[0x64, 0xff9b], 96, 6], // NAT64
  [[0x2002], 16, 1], // 6to4
];

function parseHextets(text: string): number[] | null {
  if (text === "") return [];
  const groups = text.split(":");
  return groups.every((group) => /^[0-9a-f]{1,4}$/.test(group)) ? groups.map((group) => parseInt(group, 16)) : null;
}

// Rewrites a dotted IPv4 tail as two hextets; null when the tail is not valid IPv4.
function expandIPv4Tail(text: string): string | null {
  const cut = text.lastIndexOf(":");
  const tail = text.slice(cut + 1);
  if (!tail.includes(".")) return text;
  if (isIP(tail) !== 4) return null;
  const value = ipv4ToInt(tail);
  return `${text.slice(0, cut + 1)}${(value >>> 16).toString(16)}:${(value & 0xffff).toString(16)}`;
}

// "::" must stand for at least one zero hextet; without it the address must already have eight.
function joinHalves(head: number[], tail: number[], compressed: boolean): number[] | null {
  const missing = 8 - head.length - tail.length;
  if (compressed ? missing < 1 : missing !== 0) return null;
  return [...head, ...Array<number>(missing).fill(0), ...tail];
}

function parseIPv6(address: string): number[] | null {
  const text = expandIPv4Tail(address.toLowerCase().replace(/%.*$/, ""));
  const halves = text?.split("::") ?? [];
  if (halves.length === 0 || halves.length > 2) return null;
  const head = parseHextets(halves[0] ?? "");
  const tail = parseHextets(halves[1] ?? "");
  return head && tail ? joinHalves(head, tail, halves.length === 2) : null;
}

function isInIPv6Range(hextets: readonly number[], [prefix, bits]: IPv6Range): boolean {
  return hextets.every((hextet, index) => {
    const maskBits = Math.min(Math.max(bits - index * 16, 0), 16);
    const mask = (0xffff << (16 - maskBits)) & 0xffff;
    return (hextet & mask) === ((prefix[index] ?? 0) & mask);
  });
}

function isBlockedIPv6(address: string): boolean {
  const hextets = parseIPv6(address);
  if (!hextets) return true;
  if (BLOCKED_IPV6_RANGES.some((range) => isInIPv6Range(hextets, range))) return true;
  const embedding = IPV4_EMBEDDING_RANGES.find(([prefix, bits]) => isInIPv6Range(hextets, [prefix, bits]));
  if (!embedding) return false;
  const high = hextets[embedding[2]] ?? 0;
  const low = hextets[embedding[2] + 1] ?? 0;
  return isBlockedIPv4([high >>> 8, high & 0xff, low >>> 8, low & 0xff].join("."));
}

// Anything that is not a parseable IP counts as blocked, so odd forms fail closed.
function isBlockedIp(address: string): boolean {
  const version = isIP(address);
  if (version === 4) return isBlockedIPv4(address);
  if (version === 6) return isBlockedIPv6(address);
  return true;
}

function isBlockedHostname(host: string): boolean {
  return host === "localhost" || !host.includes(".") || BLOCKED_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

function isValidLabel(label: string): boolean {
  return label.length > 0 && label.length <= 63 && /^[a-z0-9-]+$/.test(label) && !label.startsWith("-") && !label.endsWith("-");
}

function isValidHostname(host: string): boolean {
  if (!host || host.length > 253 || /[\s/@\\]/.test(host)) return false;
  if (isIP(host)) return true;
  return host.split(".").every(isValidLabel);
}

async function resolveHostAddresses(host: string): Promise<string[]> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const entries = await Promise.race([
      dns.lookup(host, { all: true, verbatim: true }),
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new Error("DNS lookup timed out")), DNS_LOOKUP_TIMEOUT_MS);
      }),
    ]);
    return entries.map((entry) => entry.address);
  } finally {
    clearTimeout(timeout);
  }
}

// Rejects when DNS fails or times out; callers treat that as unsafe.
export async function isSafeExternalHost(host: string, allowlist: readonly string[] = []): Promise<boolean> {
  const normalized = normalizeHost(host);
  if (!isHostAllowedByAllowlist(normalized, allowlist)) return false;
  if (!isValidHostname(normalized)) return false;
  if (isIP(normalized)) return !isBlockedIp(normalized);
  if (isBlockedHostname(normalized)) return false;

  const addresses = await resolveHostAddresses(normalized);
  return addresses.length > 0 && addresses.every((address) => !isBlockedIp(address));
}
