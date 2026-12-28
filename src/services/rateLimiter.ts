export interface RateLimits {
  maxConcurrent: number;
  /** The most tasks that may start within any `windowMs`. */
  maxPerWindow?: number;
  windowMs?: number;
  /** Give up on a task that has waited this long to start. */
  maxWaitMs?: number;
}

export class QueueTimeoutError extends Error {}

/**
 * How much of what the window allows may be used for a task to start, whatever
 * used it, so that there is room for those that are more urgent.
 */
const SHARES = { low: 0.5, middle: 0.7, normal: 1 };

type Level = keyof typeof SHARES;

const LEVELS: Level[] = ["low", "middle", "normal"];

/**
 * How urgent a task is, which can change while it waits. The more urgent ones go
 * first. One below normal never gives up, and at least one starts in every window.
 */
export class Priority {
  private readonly listeners = new Set<() => void>();

  constructor(private current: Level = "normal") {}

  get level(): Level {
    return this.current;
  }

  /** Make it at least as urgent as this. */
  raise(level: Level): void {
    if (LEVELS.indexOf(level) <= LEVELS.indexOf(this.current)) return;
    this.current = level;
    for (const listener of this.listeners) listener();
  }

  /** @returns A function that ends it. */
  onRaise(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }
}

export interface RunOptions {
  signal?: AbortSignal;
  /** By default normal. */
  priority?: Priority;
}

interface Waiter {
  start: () => void;
  priority: Priority;
  since: number;
}

/** Runs tasks in order, within a concurrency limit and a rate limit. */
export class RateLimiter {
  private active = 0;
  private pausedUntil = 0;
  private starts: number[] = [];
  private readonly lastStarts: Record<Level, number> = { low: -Infinity, middle: -Infinity, normal: -Infinity };
  private readonly queue: Waiter[] = [];
  private timer?: NodeJS.Timeout;

  constructor(private readonly limits: RateLimits) {}

  async run<T>(task: () => Promise<T>, options: RunOptions = {}): Promise<T> {
    await this.waitForTurn(options);
    try {
      return await task();
    } finally {
      this.active--;
      this.startNext();
    }
  }

  /** Start nothing for the next `ms`, e.g. because the service asked for it. */
  pause(ms: number): void {
    this.pausedUntil = Math.max(this.pausedUntil, performance.now() + ms);
  }

  private waitForTurn({ signal, priority = new Priority() }: RunOptions): Promise<void> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(toError(signal.reason));
        return;
      }
      let deadline: NodeJS.Timeout | undefined;
      const cleanUp = () => {
        clearTimeout(deadline);
        signal?.removeEventListener("abort", onAbort);
        stopListening();
      };
      const giveUp = (error: Error) => {
        cleanUp();
        this.queue.splice(this.queue.indexOf(waiter), 1);
        reject(error);
      };
      const onAbort = () => giveUp(toError(signal?.reason));
      const startDeadline = () => {
        if (this.limits.maxWaitMs === undefined || priority.level !== "normal") return;
        deadline = setTimeout(
          () => giveUp(new QueueTimeoutError("Waited too long to start.")),
          this.limits.maxWaitMs
        );
      };
      const stopListening = priority.onRaise(() => {
        startDeadline();
        this.startNext();
      });
      const waiter: Waiter = {
        priority,
        since: performance.now(),
        start: () => {
          cleanUp();
          resolve();
        },
      };
      this.queue.push(waiter);
      signal?.addEventListener("abort", onAbort);
      startDeadline();
      this.startNext();
    });
  }

  private startNext(): void {
    clearTimeout(this.timer);
    while (this.active < this.limits.maxConcurrent) {
      const next = this.next();
      if (!next) return;
      if (next.wait > 0) {
        this.timer = setTimeout(() => this.startNext(), Math.ceil(next.wait));
        return;
      }
      const now = performance.now();
      this.active++;
      this.starts.push(now);
      this.lastStarts[next.waiter.priority.level] = now;
      this.queue.splice(this.queue.indexOf(next.waiter), 1);
      next.waiter.start();
    }
  }

  /** Whose turn it is, and in how many ms. */
  private next(): { waiter: Waiter; wait: number } | undefined {
    const { maxPerWindow = Infinity, windowMs = 60_000 } = this.limits;
    const wait = this.timeUntilAllowed(maxPerWindow);
    let best: { waiter: Waiter; wait: number } | undefined;
    for (const level of LEVELS) {
      const waiter = this.queue.find(({ priority }) => priority.level === level);
      if (!waiter) continue;
      if (level === "normal") return { waiter, wait };
      const overdueIn = Math.max(this.lastStarts[level], waiter.since) + windowMs - performance.now();
      if (overdueIn <= 0) return { waiter, wait };
      const share = Math.max(1, Math.floor(maxPerWindow * SHARES[level]));
      best = { waiter, wait: Math.min(this.timeUntilAllowed(share), Math.max(wait, overdueIn)) };
    }
    return best;
  }

  /** @param most How many may have started within the window. */
  private timeUntilAllowed(most: number): number {
    const now = performance.now();
    const { windowMs = 60_000 } = this.limits;
    this.starts = this.starts.filter((start) => now - start < windowMs);
    const oldest = this.starts.at(-most);
    const window = this.starts.length >= most && oldest !== undefined ? oldest + windowMs - now : 0;
    return Math.max(window, this.pausedUntil - now);
  }
}

function toError(reason: unknown): Error {
  return reason instanceof Error ? reason : new Error("Aborted.");
}
