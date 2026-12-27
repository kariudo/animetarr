export interface RateLimits {
  maxConcurrent: number;
  /** The most tasks that may start within any `windowMs`. */
  maxPerWindow?: number;
  windowMs?: number;
  /** Give up on a task that has waited this long to start. */
  maxWaitMs?: number;
}

export class QueueTimeoutError extends Error {}

interface Waiter {
  start: () => void;
}

/** Runs tasks in order, within a concurrency limit and a rate limit. */
export class RateLimiter {
  private active = 0;
  private pausedUntil = 0;
  private starts: number[] = [];
  private readonly queue: Waiter[] = [];
  private timer?: NodeJS.Timeout;

  constructor(private readonly limits: RateLimits) {}

  async run<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    await this.waitForTurn(signal);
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

  private waitForTurn(signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(toError(signal.reason));
        return;
      }
      let deadline: NodeJS.Timeout | undefined;
      const cleanUp = () => {
        clearTimeout(deadline);
        signal?.removeEventListener("abort", onAbort);
      };
      const giveUp = (error: Error) => {
        cleanUp();
        this.queue.splice(this.queue.indexOf(waiter), 1);
        reject(error);
      };
      const onAbort = () => giveUp(toError(signal?.reason));
      const waiter: Waiter = {
        start: () => {
          cleanUp();
          resolve();
        },
      };
      this.queue.push(waiter);
      signal?.addEventListener("abort", onAbort);
      if (this.limits.maxWaitMs !== undefined) {
        deadline = setTimeout(
          () => giveUp(new QueueTimeoutError("Waited too long to start.")),
          this.limits.maxWaitMs
        );
      }
      this.startNext();
    });
  }

  private startNext(): void {
    clearTimeout(this.timer);
    while (this.queue.length > 0 && this.active < this.limits.maxConcurrent) {
      const wait = this.timeUntilAllowed();
      if (wait > 0) {
        this.timer = setTimeout(() => this.startNext(), Math.ceil(wait));
        return;
      }
      this.active++;
      this.starts.push(performance.now());
      this.queue.shift()?.start();
    }
  }

  private timeUntilAllowed(): number {
    const now = performance.now();
    const { maxPerWindow = Infinity, windowMs = 60_000 } = this.limits;
    this.starts = this.starts.filter((start) => now - start < windowMs);
    const window = this.starts.length >= maxPerWindow ? this.starts[0] + windowMs - now : 0;
    return Math.max(window, this.pausedUntil - now);
  }
}

function toError(reason: unknown): Error {
  return reason instanceof Error ? reason : new Error("Aborted.");
}
