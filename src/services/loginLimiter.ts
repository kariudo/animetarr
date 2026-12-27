import { isIPv6 } from "node:net";

const WINDOW_MS = 15 * 60_000;
/** Enough for typing errors, but only about 1,000 guesses a day. */
const FAILURES_PER_CLIENT = 10;
/** For someone with many addresses. It also limits how much is remembered. */
const FAILURES_IN_TOTAL = 100;

interface Failures {
  count: number;
  /** When they are forgotten. */
  until: number;
}

/** Slows down guessing the password. It is only kept in memory. */
export class LoginLimiter {
  private readonly clients = new Map<string, Failures>();
  private total: Failures = { count: 0, until: 0 };

  /** How long this client has to wait before it may try, or 0. */
  waitMs(address: string): number {
    const now = Date.now();
    const client = this.clients.get(keyOf(address));
    const until = Math.max(
      client && client.count >= FAILURES_PER_CLIENT ? client.until : 0,
      this.total.count >= FAILURES_IN_TOTAL ? this.total.until : 0
    );
    return Math.max(0, until - now);
  }

  /** Remember the outcome of an attempt. */
  record(address: string, succeeded: boolean): void {
    const key = keyOf(address);
    if (succeeded) {
      this.clients.delete(key);
      return;
    }
    const now = Date.now();
    for (const [other, { until }] of this.clients) if (until <= now) this.clients.delete(other);
    this.clients.set(key, plusOne(this.clients.get(key), now));
    this.total = plusOne(this.total, now);
  }
}

function plusOne(failures: Failures | undefined, now: number): Failures {
  return failures && failures.until > now
    ? { count: failures.count + 1, until: failures.until }
    : { count: 1, until: now + WINDOW_MS };
}

/**
 * One IPv6 customer has many addresses to try from: a /64 at least, and often a
 * whole /56.
 */
function keyOf(address: string): string {
  if (!isIPv6(address)) return address;
  const [start, end] = address.split("%")[0].toLowerCase().split("::");
  const head = start ? start.split(":") : [];
  const tail = end ? end.split(":") : [];
  const missing = end === undefined ? 0 : Math.max(0, 8 - head.length - tail.length);
  const groups = [...head, ...Array.from({ length: missing }, () => "0"), ...tail];
  const [a, b, c, d] = groups.map((group) => parseInt(group, 16));
  return `${[a, b, c, d & 0xff00].map((group) => group.toString(16)).join(":")}::/56`;
}
