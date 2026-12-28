import { describeUnexpected, UpstreamError } from "../errors";
import type { AnichartMedia, MatchTarget } from "../models";
import { type StoredText, targetKey, type TargetText, type TextStore } from "./repositories";

const MINUTE_MS = 60_000;
/** How long a text is used before it is looked up again. */
const LIFETIME_MS = 30 * 24 * 60 * MINUTE_MS;
/** A new series often gets its English description later. */
const EMPTY_LIFETIME_MS = 7 * 24 * 60 * MINUTE_MS;
/** How long to wait after a text could not be looked up or stored. */
const RETRY_MS = 5 * MINUTE_MS;
/** The same if the service answers, but does not say enough. */
const UNKNOWN_RETRY_MS = 60 * MINUTE_MS;
/** The same if there is no such series or movie any more. */
const GONE_RETRY_MS = 24 * 60 * MINUTE_MS;
const MAX_CONCURRENT = 2;
/** Enough for a season. More than this are left for the next time that they are listed. */
const MAX_WAITING = 250;
const MAX_ATTEMPTS = 2_000;

/**
 * @returns The text, or none if there is no such series or movie any more.
 * `isKnown` is false if the service did not say enough to tell.
 */
export type LookUpText = (
  show: AnichartMedia,
  target: MatchTarget,
  signal: AbortSignal
) => Promise<{ isKnown: boolean; text?: TargetText }>;

interface Job {
  show: AnichartMedia;
  target: MatchTarget;
  /** What was stored when it was found to be missing or old. */
  old?: StoredText;
}

/**
 * The titles and descriptions of the series and movies that shows belong to.
 * What is missing or old is looked up in the background, so that nobody has to
 * wait for it.
 */
export class TargetTexts {
  /** By target, because several shows can belong to the same series. */
  private readonly waiting = new Map<string, Job>();
  private readonly running = new Set<string>();
  /** When to try again those that failed. */
  private readonly retryAt = new Map<string, number>();
  private readonly closed = new AbortController();
  private lookUp?: LookUpText;

  /** @param startLookingUp Called before every series of lookups. */
  constructor(
    private readonly store: TextStore,
    private readonly startLookingUp: () => LookUpText
  ) {}

  get(target: MatchTarget): { title: string | null; description: string | null } {
    const { title = null, description = null } = this.store.get(target) ?? {};
    return { title, description };
  }

  /** Keep what a match has shown anyway, if it is not known yet. */
  learn(target: MatchTarget, text: TargetText): void {
    const old = this.store.get(target);
    if (isDue(old)) this.store.renew(target, text, old);
  }

  /** It was just looked up, and the service did not say enough. */
  postpone(target: MatchTarget): void {
    this.retryLater(targetKey(target), UNKNOWN_RETRY_MS);
  }

  /** Look the text up again if it is missing or old. Returns at once. */
  refresh(show: AnichartMedia, target: MatchTarget): void {
    const key = targetKey(target);
    if (this.closed.signal.aborted || this.running.has(key) || this.waiting.has(key)) return;
    const old = this.store.get(target);
    // For the description of a movie alone, no request is made.
    const isWanted = target.kind === "series" ? isDue(old) : old !== undefined && isOld(old);
    if (!isWanted || Date.now() < (this.retryAt.get(key) ?? 0)) return;
    if (this.waiting.size >= MAX_WAITING) return;
    this.waiting.set(key, { show, target, old });
    if (this.running.size < MAX_CONCURRENT) void this.work();
  }

  /** Call this before the database is closed, because nothing is stored after it. */
  stop(): void {
    this.closed.abort();
    this.waiting.clear();
    this.store.stop();
  }

  /** Never rejects, because nobody waits for it. */
  private async work(): Promise<void> {
    for (;;) {
      const [next] = this.waiting;
      if (!next) break;
      const [key, job] = next;
      this.waiting.delete(key);
      this.running.add(key);
      this.lookUp ??= this.startLookingUp();
      try {
        await this.renew(key, job, this.lookUp);
      } catch (error) {
        this.failed(key, error);
      } finally {
        this.running.delete(key);
      }
    }
    if (this.running.size === 0) this.lookUp = undefined;
  }

  private async renew(key: string, { show, target, old }: Job, lookUp: LookUpText): Promise<void> {
    const { isKnown, text } = await lookUp(show, target, this.closed.signal);
    // The database may be closed now.
    if (this.closed.signal.aborted) return;
    if (!isKnown) {
      this.retryLater(key, UNKNOWN_RETRY_MS);
      return;
    }
    // Also after it worked, in case that it is not stored.
    this.retryLater(key, text ? RETRY_MS : GONE_RETRY_MS);
    // What is gone keeps the text that it had.
    const kept = text ?? (old && { title: old.title, description: old.description ?? null });
    if (kept) this.store.renew(target, kept, old);
  }

  private failed(key: string, error: unknown): void {
    if (this.closed.signal.aborted) return;
    this.retryLater(key, RETRY_MS);
    // The status shows when a service does not answer.
    if (error instanceof UpstreamError) return;
    console.error(`Looking up the text of a match failed: ${describeUnexpected(error)}`);
  }

  private retryLater(key: string, ms: number): void {
    this.retryAt.delete(key);
    this.retryAt.set(key, Date.now() + ms);
    const [oldest] = this.retryAt.keys();
    if (this.retryAt.size > MAX_ATTEMPTS) this.retryAt.delete(oldest);
  }
}

function isDue(stored: StoredText | undefined): boolean {
  return stored?.description === undefined || isOld(stored);
}

const isOld = ({ checkedAt, description }: StoredText) =>
  Date.now() - checkedAt >= (description === null ? EMPTY_LIFETIME_MS : LIFETIME_MS);
