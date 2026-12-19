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

function isBlockedIPv6(address: string): boolean {
  const normalized = address.toLowerCase();
  if (normalized === "::" || normalized === "::1") return true;
  if (normalized.startsWith("::ffff:")) return isBlockedIp(normalized.slice("::ffff:".length));

  const first = parseInt(normalized.split(":")[0] ?? "", 16);
  if (!Number.isFinite(first)) return false;
  return (
    (first & 0xfe00) === 0xfc00 || // unique local fc00::/7
    (first & 0xffc0) === 0xfe80 || // link-local fe80::/10
    (first & 0xff00) === 0xff00 // multicast ff00::/8
  );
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
