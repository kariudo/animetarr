import { describeUnexpected, UpstreamError } from "../errors";
import type { AnichartMedia, MatchTarget } from "../models";
import { StorageError } from "./db";
import { type MatchOverrides, type StoredTitle, titleKey } from "./repositories";

const MINUTE_MS = 60_000;
/** How long the title of a choice is used before it is looked up again. */
const LIFETIME_MS = 30 * 24 * 60 * MINUTE_MS;
/** How long to wait after a title could not be looked up or stored. */
const RETRY_MS = 5 * MINUTE_MS;
const MAX_CONCURRENT = 2;
/** More than this are left for the next time that they are listed. */
const MAX_WAITING = 100;

/**
 * @returns The title, or none if there is no such series or movie any more.
 * `isKnown` is false if the service did not say enough to tell.
 */
export type LookUpTitle = (
  show: AnichartMedia,
  target: MatchTarget,
  signal: AbortSignal
) => Promise<{ isKnown: boolean; title?: string }>;

interface Job {
  show: AnichartMedia;
  target: MatchTarget;
  /** What was stored when it was found to be old. */
  old: StoredTitle;
}

interface Attempt {
  old: StoredTitle;
  retryAt: number;
  /** Only if it was found but could not be stored. */
  title?: string;
}

/**
 * The titles of the series and movies that the user chose. Old ones are looked
 * up again in the background, so that nobody has to wait for a title.
 */
export class ChosenTitles {
  /** By target, because several shows can belong to the same series. */
  private readonly waiting = new Map<string, Job>();
  private readonly running = new Set<string>();
  private readonly attempts = new Map<string, Attempt>();
  private readonly closed = new AbortController();
  private lookUp?: LookUpTitle;

  /** @param startLookingUp Called before every series of lookups. */
  constructor(
    private readonly overrides: MatchOverrides,
    private readonly startLookingUp: () => LookUpTitle
  ) {}

  get(target: MatchTarget): string | null {
    const stored = this.overrides.titleOf(target);
    const attempt = this.attempts.get(titleKey(target));
    if (attempt?.title !== undefined && isSame(attempt.old, stored)) return attempt.title;
    return stored?.title ?? null;
  }

  /** Look the title up again if it is old. Returns at once. */
  refresh(show: AnichartMedia, target: MatchTarget): void {
    const key = titleKey(target);
    if (this.closed.signal.aborted || this.running.has(key) || this.waiting.has(key)) return;
    const old = this.overrides.titleOf(target);
    if (!old || Date.now() - old.checkedAt < LIFETIME_MS) return;
    const attempt = this.attempts.get(key);
    if (attempt && isSame(attempt.old, old) && Date.now() < attempt.retryAt) return;
    if (this.waiting.size >= MAX_WAITING) return;
    this.waiting.set(key, { show, target, old });
    if (this.running.size < MAX_CONCURRENT) void this.work();
  }

  /** Call this before the database is closed, because nothing is stored after it. */
  stop(): void {
    this.closed.abort();
    this.waiting.clear();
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
        this.failed(key, job, error);
      } finally {
        this.running.delete(key);
      }
    }
    if (this.running.size === 0) this.lookUp = undefined;
  }

  private async renew(key: string, { show, target, old }: Job, lookUp: LookUpTitle): Promise<void> {
    const { isKnown, title = old.title } = await lookUp(show, target, this.closed.signal);
    // The database may be closed now.
    if (this.closed.signal.aborted) return;
    if (!isKnown) {
      this.attempts.set(key, { old, retryAt: Date.now() + RETRY_MS });
      return;
    }
    try {
      this.overrides.renewTitle(target, title, old);
      this.attempts.delete(key);
    } catch (error) {
      if (!(error instanceof StorageError)) throw error;
      console.warn(`Continuing without storing the title of a match. ${error.message}`);
      this.attempts.set(key, { old, title, retryAt: Date.now() + RETRY_MS });
    }
  }

  private failed(key: string, { old }: Job, error: unknown): void {
    if (this.closed.signal.aborted) return;
    this.attempts.set(key, { old, retryAt: Date.now() + RETRY_MS });
    // The status shows when a service does not answer.
    if (error instanceof UpstreamError) return;
    console.error(`Looking up the title of a match failed: ${describeUnexpected(error)}`);
  }
}

function isSame(a: StoredTitle, b: StoredTitle | undefined): boolean {
  return a.title === b?.title && a.checkedAt === b.checkedAt;
}
