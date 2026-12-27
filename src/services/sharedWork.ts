interface Running<T> {
  result: Promise<T>;
  /** How many callers still wait for the result. */
  waiting: number;
  stop: AbortController;
}

/** Lets callers that ask for the same thing at the same time share the work. */
export class SharedWork<T> {
  private readonly running = new Map<string, Running<T>>();

  /**
   * Do the work, or wait for the same work that somebody else has started. A
   * caller that gives up doesn't affect the others: the work is only stopped
   * when nobody waits for it any more.
   *
   * @throws The reason of the signal if it is aborted.
   */
  async run(
    key: string,
    work: (signal: AbortSignal) => Promise<T>,
    signal?: AbortSignal
  ): Promise<T> {
    signal?.throwIfAborted();
    const shared = this.running.get(key) ?? this.start(key, work);
    shared.waiting++;
    let giveUp: (() => void) | undefined;
    try {
      return await new Promise<T>((resolve, reject) => {
        giveUp = () => reject(toError(signal?.reason));
        signal?.addEventListener("abort", giveUp);
        shared.result.then(resolve, reject);
      });
    } finally {
      if (giveUp) signal?.removeEventListener("abort", giveUp);
      shared.waiting--;
      if (shared.waiting === 0) {
        this.forget(key, shared);
        shared.stop.abort();
      }
    }
  }

  private start(key: string, work: (signal: AbortSignal) => Promise<T>): Running<T> {
    const stop = new AbortController();
    const shared = { result: work(stop.signal), waiting: 0, stop };
    this.running.set(key, shared);
    const forget = () => this.forget(key, shared);
    shared.result.then(forget, forget);
    return shared;
  }

  private forget(key: string, shared: Running<T>): void {
    if (this.running.get(key) === shared) this.running.delete(key);
  }
}

function toError(reason: unknown): Error {
  return reason instanceof Error ? reason : new Error("Aborted.");
}
