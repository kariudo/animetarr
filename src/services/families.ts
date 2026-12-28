// Finds out from AniList what belongs to a franchise, in the background, and
// remembers it. It can always be asked again, so it is stored like a cache.
import { z } from "zod";

import { describeUnexpected, UpstreamError } from "../errors";
import type { FranchiseLookup } from "../models";
import type { AniList } from "./anichart";
import { StorageError } from "./db";
import {
  type FamilyMember,
  familyMemberSchema,
  familyOf,
  type FamilyShow,
  type FamilyWords,
  familyWordsSchema,
} from "./family";
import { PER_PAGE } from "./graphQLQuery";
import { RateLimiter, type RateLimits } from "./rateLimiter";
import type { KeyValueStore } from "./repositories";

const DAY_MS = 24 * 60 * 60 * 1000;
/** Seasons tell about new shows too, so this is only for what they can't tell. */
const REFRESH_MS = 7 * DAY_MS;
/** Also keeps what was only looked at, or is not blocked any more, for a while. */
const LIFETIME_MS = 90 * DAY_MS;
const RETRY_MS = 5 * 60 * 1000;
/** Several times the largest one, Gundam. Stops if AniList relates everything. */
const MAX_SHOWS = 600;
/** Less than half of what AniList allows, so that seasons can still be loaded. */
const PACE = { maxConcurrent: 1, maxPerWindow: 12, windowMs: 60_000 };

const storedSchema = z.object({
  /** In milliseconds since 1970. */
  checkedAt: z.int(),
  members: z.array(familyMemberSchema),
  words: familyWordsSchema,
});

type Stored = z.infer<typeof storedSchema>;

/** Change the number with the rules in family.ts. */
const keyOf = (id: number) => `family:1:${id}`;

export interface KnownFamily {
  members: FamilyMember[];
  /** Undefined while it is not complete. */
  words?: FamilyWords;
  lookup: FranchiseLookup;
}

export class Families {
  /** Also has what could not be stored. */
  private readonly known = new Map<number, Stored>();
  private readonly walks = new Map<number, Promise<void>>();
  /** What an unfinished walk has seen, so that the next one can go on from there. */
  private readonly seen = new Map<number, Map<number, FamilyShow>>();
  private readonly failures = new Map<number, { message: string; retryAt: number }>();
  private readonly limiter: RateLimiter;
  private readonly stopped = new AbortController();

  constructor(
    private readonly anilist: Pick<AniList, "getRelations">,
    private readonly kv: KeyValueStore,
    pace: RateLimits = PACE
  ) {
    this.limiter = new RateLimiter(pace);
  }

  /** End what runs in the background. Call this before the database is closed. */
  stop(): void {
    this.stopped.abort();
  }

  /** What is known of the family of a show, without asking AniList. */
  get(id: number): KnownFamily {
    const stored = this.recall(id);
    if (stored) {
      const { members, words, checkedAt } = stored;
      return { members, words, lookup: { status: "complete", checkedAt: new Date(checkedAt).toISOString() } };
    }
    const failure = this.failures.get(id);
    return {
      members: [...familyOf(id, this.seen.get(id) ?? new Map()).members.values()],
      lookup:
        failure && !this.walks.has(id)
          ? { status: "error", message: failure.message }
          : { status: "looking-up" },
    };
  }

  /**
   * Look up in the background what is not known yet. Of those that are old, only
   * the oldest is looked up again, so that a long list doesn't hold up a season.
   */
  keepFresh(ids: number[]): void {
    const known = ids.map((id) => ({ id, checkedAt: this.recall(id)?.checkedAt }));
    for (const { id, checkedAt } of known) if (checkedAt === undefined) this.start(id);
    const [oldest] = known
      .filter(({ checkedAt }) => checkedAt !== undefined && checkedAt < Date.now() - REFRESH_MS)
      .sort((a, b) => (a.checkedAt ?? 0) - (b.checkedAt ?? 0));
    if (oldest) this.start(oldest.id);
  }

  /** Wait until the lookup of a family ends, but not longer than this. */
  async settled(id: number, maxWaitMs: number, signal: AbortSignal): Promise<void> {
    const walk = this.walks.get(id);
    if (!walk) return;
    let timer: NodeJS.Timeout | undefined;
    let giveUp: (() => void) | undefined;
    const enough = new Promise<void>((resolve) => {
      giveUp = resolve;
      timer = setTimeout(resolve, maxWaitMs);
      signal.addEventListener("abort", giveUp);
    });
    await Promise.race([walk, enough]);
    clearTimeout(timer);
    if (giveUp) signal.removeEventListener("abort", giveUp);
  }

  /** Remember members that a season told about, so that others can be found through them. */
  learn(id: number, members: FamilyMember[]): void {
    const stored = this.recall(id);
    if (stored && members.length > 0) {
      this.remember(id, { ...stored, members: [...stored.members, ...members] });
    }
  }

  private start(id: number): void {
    const failure = this.failures.get(id);
    if (this.walks.has(id) || this.stopped.signal.aborted) return;
    if (failure && failure.retryAt > Date.now()) return;
    const walk = this.walk(id)
      .then(() => void this.failures.delete(id))
      .catch((error: unknown) => {
        if (this.stopped.signal.aborted) return;
        const isKnown = error instanceof UpstreamError;
        if (!isKnown) console.error(`Looking up a franchise failed: ${describeUnexpected(error)}`);
        const message = isKnown ? error.message : "Something unexpected went wrong. The log has the details.";
        this.failures.set(id, { message, retryAt: Date.now() + RETRY_MS });
      })
      .finally(() => this.walks.delete(id));
    this.walks.set(id, walk);
  }

  /** Ask about the family, then about what that relates to it, until there is nothing new. */
  private async walk(id: number): Promise<void> {
    const shows = this.seen.get(id) ?? new Map<number, FamilyShow>();
    this.seen.set(id, shows);
    // All at once, because they are likely to belong to it still.
    const before = this.recall(id);
    let family = familyOf(id, shows);
    let missing = [...new Set([...(before?.members.map((one) => one.id) ?? []), ...family.missing])].filter(
      (one) => !shows.has(one)
    );
    /** Not on AniList any more, or for adults. */
    const absent = new Set<number>();
    while (missing.length > 0) {
      if (shows.size >= MAX_SHOWS) {
        console.warn(`The franchise of AniList ${id} has more than ${MAX_SHOWS} shows. The rest is left out.`);
        break;
      }
      const page = missing.slice(0, PER_PAGE);
      const { signal } = this.stopped;
      const found = await this.limiter.run(() => this.anilist.getRelations(page, signal), signal);
      for (const show of found) shows.set(show.id, show);
      for (const one of page) if (!shows.has(one)) absent.add(one);
      family = familyOf(id, shows);
      const next = missing.slice(PER_PAGE);
      missing = (next.length > 0 ? next : family.missing).filter((one) => !absent.has(one));
    }
    const members = [...family.members.values()].filter(
      (member) => member.id === id || !absent.has(member.id)
    );
    // Without the show that it starts from, nothing can be said about the rest.
    const isGone = absent.has(id) && before !== undefined;
    const found = isGone ? before : { members, words: family.words };
    this.remember(id, { ...found, checkedAt: Date.now() });
    this.seen.delete(id);
  }

  private recall(id: number): Stored | undefined {
    const known = this.known.get(id);
    if (known) return known;
    try {
      const stored = this.kv.get(keyOf(id), storedSchema);
      if (stored) this.known.set(id, stored);
      return stored;
    } catch (error) {
      if (!(error instanceof StorageError)) throw error;
      return undefined;
    }
  }

  private remember(id: number, family: Stored): void {
    this.known.set(id, family);
    this.kv.setIfPossible(keyOf(id), family, LIFETIME_MS);
  }
}
