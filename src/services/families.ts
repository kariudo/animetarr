// Finds out from AniList what belongs to a franchise, in the background, and
// remembers it. It can always be asked again, so it is stored like a cache.
import { z } from "zod";

import { describeUnexpected, UpstreamError } from "../errors";
import type { FranchiseLookup, WiderFranchise } from "../models";
import type { AniList } from "./anichart";
import { StorageError } from "./db";
import {
  type FamilyMember,
  familyMemberSchema,
  familyOf,
  type FamilyShow,
  familyShowSchema,
  type FamilyWords,
  familyWordsSchema,
  isCrossover,
  nameFamily,
  nearShowSchema,
  shareWords,
  titleOfWords,
} from "./family";
import { PER_PAGE } from "./graphQLQuery";
import { Priority } from "./rateLimiter";
import { Recent } from "./recent";
import type { KeyValueStore } from "./repositories";

const DAY_MS = 24 * 60 * 60 * 1000;
/** Seasons tell about new shows too, so this is only for what they can't tell. */
const REFRESH_MS = 7 * DAY_MS;
/** Also keeps what was only looked at, or is not blocked any more, for a while. */
const LIFETIME_MS = 90 * DAY_MS;
const RETRY_MS = 5 * 60 * 1000;
/** Several times the largest one, Gundam. Stops if AniList relates everything. */
const MAX_SHOWS = 600;
const RECENT_MS = 10 * 60 * 1000;
const MAX_RECENT = 2_000;
/** Franchises that are looked at to find the one that a show is only a part of. */
const MAX_WIDER = 6;
/** How much larger it must be. One more song is no other franchise. */
const MIN_WIDER = 1.5;

const storedSchema = z.object({
  /** In milliseconds since 1970. */
  checkedAt: z.int(),
  members: z.array(familyMemberSchema),
  words: familyWordsSchema,
  /** See Family. Not there if it was stored by an older version. */
  neighbours: z.array(nearShowSchema).optional(),
  /** The titles of the show that it starts from. As above. */
  title: familyShowSchema.shape.title.optional(),
});

type Stored = z.infer<typeof storedSchema>;

/** Change the number with the rules in family.ts. */
const keyOf = (id: number) => `family:1:${id}`;

/** A lookup that is under way. */
interface Walk {
  ended: Promise<void>;
  cancel: AbortController;
  priority: Priority;
  /** Somebody has asked for it, whether or not it is in the block list. */
  isWanted: boolean;
}

export interface KnownFamily {
  members: FamilyMember[];
  /** Undefined while it is not complete. */
  words?: FamilyWords;
  lookup: FranchiseLookup;
}

export class Families {
  /** Also has what could not be stored. */
  private readonly known = new Map<number, Stored>();
  private readonly walks = new Map<number, Walk>();
  /** What an unfinished walk has seen, so that the next one can go on from there. */
  private readonly seen = new Map<number, Map<number, FamilyShow>>();
  /** The larger franchise has most of the shows that were just looked up for its part. */
  private readonly recent = new Recent<FamilyShow>(RECENT_MS, MAX_RECENT);
  private readonly failures = new Map<number, { message: string; retryAt: number }>();
  /** Those whose larger franchise is to be looked for in the background, in this order. */
  private waiting: number[] = [];
  private searching?: { id: number; stop: AbortController };
  private readonly stopped = new AbortController();

  constructor(
    private readonly anilist: Pick<AniList, "getRelations">,
    private readonly kv: KeyValueStore
  ) {}

  /** End what runs in the background. Call this before the database is closed. */
  stop(): void {
    this.stopped.abort();
  }

  /** What to call the family of a show. Undefined while that is not known. */
  nameOf(id: number): string | undefined {
    const stored = this.recall(id);
    return stored && nameFamily(stored.members, stored.words);
  }

  /** What is known of the family of a show, without asking AniList. */
  get(id: number): KnownFamily {
    const stored = this.recall(id);
    const failure = this.failures.get(id);
    if (stored) {
      const { members, words } = stored;
      const checkedAt = new Date(stored.checkedAt).toISOString();
      const refreshError = failure && { refreshError: failure.message };
      return { members, words, lookup: { status: "complete", checkedAt, ...refreshError } };
    }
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
      // One that keeps failing doesn't hold up the others.
      .filter(({ id }) => !this.isPostponed(id))
      .sort((a, b) => (a.checkedAt ?? 0) - (b.checkedAt ?? 0));
    if (oldest) this.start(oldest.id);
  }

  /** Look up a family that the user waits for, before anything else. */
  hurry(id: number): void {
    this.keepFresh([id]);
    this.raise(id, "normal");
  }

  private raise(id: number, level: "middle" | "normal"): void {
    const walk = this.walks.get(id);
    if (!walk) return;
    walk.isWanted = true;
    walk.priority.raise(level);
  }

  /** End the lookups that were only for an entry of the block list. */
  forget(id: number): void {
    this.waiting = this.waiting.filter((one) => one !== id);
    if (this.searching?.id === id) {
      const next = this.nextFor(id);
      this.searching.stop.abort();
      if (next !== undefined && next !== id) this.cancel(next);
    }
    this.cancel(id);
  }

  private cancel(id: number): void {
    const walk = this.walks.get(id);
    if (!walk || walk.isWanted) return;
    walk.cancel.abort();
    this.walks.delete(id);
    this.seen.delete(id);
  }

  /** Wait until the lookup of a family ends. */
  async settled(id: number, signal: AbortSignal): Promise<void> {
    const walk = this.walks.get(id);
    if (!walk || signal.aborted) return;
    let giveUp: (() => void) | undefined;
    const enough = new Promise<void>((resolve) => {
      giveUp = resolve;
      signal.addEventListener("abort", giveUp);
    });
    await Promise.race([walk.ended, enough]);
    if (giveUp) signal.removeEventListener("abort", giveUp);
  }

  /**
   * Find the franchise that a family is only a part of, as Pokémon Horizons is of
   * Pokémon: that of a loosely related show, if it has the chosen show too by the
   * same strict rules. It goes on only as long as this is called again. What it
   * looks up is stored, so blocking that franchise takes no more requests.
   *
   * @param signal Ends the waiting, and not the lookup.
   */
  findWider(id: number, signal: AbortSignal): Promise<WiderFranchise> {
    return this.search(id, signal, true);
  }

  /** What is known of that franchise, without asking AniList. */
  getWider(id: number): WiderFranchise {
    const answer = this.widerOf(id);
    return typeof answer === "number" ? { status: "looking-up" } : answer;
  }

  /**
   * Look for the larger franchises of these in the background, after everything
   * else. One at a time, so that the first ones are not held up by the others.
   */
  keepWider(ids: number[]): void {
    this.waiting = ids.filter((id) => this.nextFor(id) !== undefined);
    if (this.searching) return;
    this.searchAll().catch((error: unknown) =>
      console.error(`Looking for a larger franchise failed: ${describeUnexpected(error)}`)
    );
  }

  private async searchAll(): Promise<void> {
    try {
      for (let id = this.waiting.shift(); id !== undefined; id = this.waiting.shift()) {
        if (this.stopped.signal.aborted) return;
        const stop = new AbortController();
        this.searching = { id, stop };
        await this.search(id, stop.signal, false);
      }
    } finally {
      this.searching = undefined;
    }
  }

  /** @param isUrgent Somebody waits for it, and asks again if the signal comes first. */
  private async search(id: number, signal: AbortSignal, isUrgent: boolean): Promise<WiderFranchise> {
    for (;;) {
      // The database may be closed by now.
      if (this.stopped.signal.aborted) return { status: "looking-up" };
      const answer = this.widerOf(id);
      if (typeof answer !== "number") return answer;
      if (signal.aborted && !isUrgent) return { status: "looking-up" };
      this.start(answer);
      if (isUrgent) this.raise(answer, "middle");
      if (signal.aborted) return { status: "looking-up" };
      await this.settled(answer, signal);
    }
  }

  private nextFor(id: number): number | undefined {
    const answer = this.widerOf(id);
    return typeof answer === "number" ? answer : undefined;
  }

  /** @returns The id of a family that has to be looked up first, or the answer. */
  private widerOf(id: number): WiderFranchise | number {
    const own = this.recall(id);
    const found: { id: number; family: Stored; ids: Set<number> }[] = [];
    const isDone = new Set([id]);
    const queue = [id];
    let looked = 0;
    for (const next of queue) {
      if (next !== id && (isDone.has(next) || looked++ >= MAX_WIDER)) continue;
      isDone.add(next);
      const family = this.recall(next);
      if (!family?.neighbours) {
        const failure = this.failures.get(next);
        return failure && this.isPostponed(next) ? { status: "error", message: failure.message } : next;
      }
      const ids = new Set(family.members.map((member) => member.id));
      if (own && next !== id && ids.has(id) && ids.size >= own.members.length * MIN_WIDER) {
        found.push({ id: next, family, ids });
        for (const one of ids) isDone.add(one);
      }
      // One more step: the only relative of some shows is a video about all of them.
      const name = own && (titleOfWords(own.words) ?? own.title);
      for (const near of family.neighbours) {
        if (next === id || (name && shareWords(name, near.title))) queue.push(near.id);
      }
    }
    const [largest, ...others] = found.sort((a, b) => b.ids.size - a.ids.size);
    if (!largest) return { status: "complete", franchise: null };
    // Only a crossover belongs to two that have little else in common.
    const isShared = others.some(
      ({ ids }) => [...ids].filter((one) => largest.ids.has(one)).length < ids.size / 2
    );
    const { members, words } = largest.family;
    // Or it is related to one that has another name, but one of its own words.
    const name = titleOfWords(words);
    const hasOther = own?.neighbours?.some(
      (near) => !largest.ids.has(near.id) && name && !shareWords(name, near.title)
    );
    if (isShared || hasOther || (own?.title && isCrossover(own.title, words))) {
      return { status: "complete", franchise: null };
    }
    const lacking = new Set(largest.ids);
    for (const member of own?.members ?? []) lacking.delete(member.id);
    const showCount = members.length;
    return {
      status: "complete",
      franchise: {
        anilistId: largest.id,
        name: nameFamily(members, words),
        showCount,
        moreCount: lacking.size,
      },
    };
  }

  /** Remember members that a season told about, so that others can be found through them. */
  learn(id: number, members: FamilyMember[]): void {
    const stored = this.recall(id);
    if (stored && members.length > 0) {
      this.remember(id, { ...stored, members: [...stored.members, ...members] });
    }
  }

  private start(id: number): void {
    if (this.walks.has(id) || this.stopped.signal.aborted || this.isPostponed(id)) return;
    const cancel = new AbortController();
    const priority = new Priority("low");
    const signal = AbortSignal.any([cancel.signal, this.stopped.signal]);
    const ended = this.walk(id, { signal, priority })
      .then(() => void this.failures.delete(id))
      .catch((error: unknown) => {
        if (signal.aborted) return;
        const isKnown = error instanceof UpstreamError;
        if (!isKnown) console.error(`Looking up a franchise failed: ${describeUnexpected(error)}`);
        const message = isKnown ? error.message : "Something unexpected went wrong. The log has the details.";
        this.failures.set(id, { message, retryAt: Date.now() + RETRY_MS });
      })
      .finally(() => {
        // It may have been cancelled, and started again since.
        if (this.walks.get(id)?.cancel === cancel) this.walks.delete(id);
      });
    this.walks.set(id, { ended, cancel, priority, isWanted: false });
  }

  private isPostponed(id: number): boolean {
    return (this.failures.get(id)?.retryAt ?? 0) > Date.now();
  }

  /** Ask about the family, then about what that relates to it, until there is nothing new. */
  private async walk(
    id: number,
    options: { signal: AbortSignal; priority: Priority }
  ): Promise<void> {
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
      const known = missing.flatMap((one) => this.recent.get(one)?.value ?? []);
      if (known.length > 0) {
        for (const show of known) shows.set(show.id, show);
        family = familyOf(id, shows);
        missing = [...new Set([...missing, ...family.missing])].filter(
          (one) => !shows.has(one) && !absent.has(one)
        );
        continue;
      }
      const page = missing.slice(0, PER_PAGE);
      const found = await this.anilist.getRelations(page, options);
      options.signal.throwIfAborted();
      for (const show of found) {
        shows.set(show.id, show);
        this.recent.set(show.id, show);
      }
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
    const found = isGone
      ? { ...before, neighbours: before.neighbours ?? [] }
      : {
          members,
          words: family.words,
          neighbours: family.near,
          title: shows.get(id)?.title,
        };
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
