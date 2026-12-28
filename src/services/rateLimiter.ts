export interface RateLimits {
  maxConcurrent: number;
  /** The most tasks that may start within any `windowMs`. */
  maxPerWindow?: number;
  windowMs?: number;
  /** Give up on a task that has waited this long to start. */
  maxWaitMs?: number;
}

export class QueueTimeoutError extends Error {}

export interface RunOptions {
  signal?: AbortSignal;
  /**
   * Let the others go first until this is aborted. Such a task only starts while
   * less than half of what the window allows is used, so that there is room for
   * the others. It never gives up, and at least one starts in every window.
   */
  lowUntil?: AbortSignal;
}

interface Waiter {
  start: () => void;
  isLow: boolean;
  since: number;
}

/** Runs tasks in order, within a concurrency limit and a rate limit. */
export class RateLimiter {
  private active = 0;
  private pausedUntil = 0;
  private starts: number[] = [];
  private lastLowStart = -Infinity;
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

  private waitForTurn({ signal, lowUntil }: RunOptions): Promise<void> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(toError(signal.reason));
        return;
      }
      let deadline: NodeJS.Timeout | undefined;
      const cleanUp = () => {
        clearTimeout(deadline);
        signal?.removeEventListener("abort", onAbort);
        lowUntil?.removeEventListener("abort", onRaise);
      };
      const giveUp = (error: Error) => {
        cleanUp();
        this.queue.splice(this.queue.indexOf(waiter), 1);
        reject(error);
      };
      const onAbort = () => giveUp(toError(signal?.reason));
      const startDeadline = () => {
        if (this.limits.maxWaitMs === undefined) return;
        deadline = setTimeout(
          () => giveUp(new QueueTimeoutError("Waited too long to start.")),
          this.limits.maxWaitMs
        );
      };
      const onRaise = () => {
        waiter.isLow = false;
        startDeadline();
        this.startNext();
      };
      const waiter: Waiter = {
        isLow: lowUntil !== undefined && !lowUntil.aborted,
        since: performance.now(),
        start: () => {
          cleanUp();
          resolve();
        },
      };
      this.queue.push(waiter);
      signal?.addEventListener("abort", onAbort);
      if (waiter.isLow) lowUntil?.addEventListener("abort", onRaise);
      else startDeadline();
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
      if (next.waiter.isLow) this.lastLowStart = now;
      this.queue.splice(this.queue.indexOf(next.waiter), 1);
      next.waiter.start();
    }
  }

  /** Whose turn it is, and in how many ms. */
  private next(): { waiter: Waiter; wait: number } | undefined {
    const { maxPerWindow = Infinity, windowMs = 60_000 } = this.limits;
    const first = this.queue.find(({ isLow }) => !isLow);
    const low = this.queue.find(({ isLow }) => isLow);
    const wait = this.timeUntilAllowed(maxPerWindow);
    if (!low) return first && { waiter: first, wait };
    const overdueIn = Math.max(this.lastLowStart, low.since) + windowMs - performance.now();
    if (overdueIn <= 0) return { waiter: low, wait };
    if (first) return { waiter: first, wait };
    const share = Math.max(1, Math.floor(maxPerWindow / 2));
    return { waiter: low, wait: Math.min(this.timeUntilAllowed(share), Math.max(wait, overdueIn)) };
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
