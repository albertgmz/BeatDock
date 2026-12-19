// Bearer token check with a temporary per-address lockout after repeated failures.
import { timingSafeEqual } from "node:crypto";

const MAX_FAILURES = 5;
const FAILURE_WINDOW_MS = 60_000;
const LOCKOUT_MS = 300_000;
const PRUNE_ABOVE = 1000;

export type AuthResult = { ok: true } | { ok: false; retryAfterSeconds?: number };

interface Failures {
  count: number;
  // While locked: when the lockout ends. Otherwise: when the failures are forgotten.
  until: number;
}

// Hashing both sides gives equal lengths, which the constant-time comparison needs.
const digest = (value: string): Uint8Array => new Bun.CryptoHasher("sha256").update(value).digest();

export function createAuth(token: string, now: () => number): (address: string, header: string | null) => AuthResult {
  const expected = digest(`Bearer ${token}`);
  const failures = new Map<string, Failures>();

  function current(address: string): Failures | undefined {
    const entry = failures.get(address);
    if (entry && entry.until <= now()) failures.delete(address);
    return failures.get(address);
  }

  function prune(): void {
    for (const address of [...failures.keys()]) current(address);
  }

  function recordFailure(address: string): void {
    if (failures.size > PRUNE_ABOVE) prune();
    const entry = current(address) ?? { count: 0, until: now() + FAILURE_WINDOW_MS };
    entry.count += 1;
    if (entry.count >= MAX_FAILURES) entry.until = now() + LOCKOUT_MS;
    failures.set(address, entry);
  }

  return (address, header) => {
    const entry = current(address);
    if (entry && entry.count >= MAX_FAILURES) return { ok: false, retryAfterSeconds: Math.ceil((entry.until - now()) / 1000) };
    if (timingSafeEqual(digest(header ?? ""), expected)) return { ok: true };
    recordFailure(address);
    return { ok: false };
  };
}
