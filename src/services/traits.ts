// What shows are like, as AniList says it: their genres, tags, studios and what
// they are based on. Looked up in the background, and kept for months.
import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";

import { describeUnexpected, UpstreamError } from "../errors";
import { lenientList } from "../models/list";
import type { AniList } from "./anichart";
import { cacheWritesOf } from "./cacheWrites";
import { type Database, StorageError } from "./db";
import { PER_PAGE } from "./graphQLQuery";
import { Priority } from "./rateLimiter";
import { access, json } from "./repositories";

const DAY_MS = 24 * 60 * 60 * 1000;
/** Tags hardly change once a show has ended. */
const REFRESH_MS = 180 * DAY_MS;
/** Before that, users of AniList still add them. */
const UNSETTLED_REFRESH_MS = 14 * DAY_MS;
/** Those that nobody has asked about for so long that they were not renewed. */
const LIFETIME_MS = 400 * DAY_MS;
/**
 * How long to wait between two requests. AniList allows about 25 a minute, and a
 * season that is opened meanwhile can need 10 of them.
 */
const PAUSE_MS = 8_000;
/** How long to wait after AniList could not be asked. */
const RETRY_MS = 5 * 60 * 1000;
/** From 0 to 100: how strongly a tag applies. The weaker ones are often arguable. */
const MIN_RANK = 50;

const traitsSchema = z.object({
  genres: z.array(z.string()),
  /** Without those that would give something away. The rank is from 50 to 100. */
  tags: z.array(z.tuple([z.string(), z.number()])),
  /** The ids of those that made it. */
  studios: z.array(z.number()),
  /** Such as "MANGA" or "ORIGINAL". */
  source: z.string().nullable(),
  /** Whether it has ended, so that not much changes any more. */
  isSettled: z.boolean(),
});

export type Traits = z.infer<typeof traitsSchema>;

/** A show in AniList's reply to traitsQuery. */
export const showTraitsSchema = z
  .object({
    id: z.number(),
    status: z.string().nullable(),
    source: z.string().nullable(),
    genres: lenientList(z.string()),
    tags: lenientList(
      z.object({
        name: z.string(),
        rank: z.number().nullable(),
        category: z.string().nullable(),
        isMediaSpoiler: z.boolean().nullable(),
      })
    ),
    studios: z.object({ nodes: lenientList(z.object({ id: z.number() })) }).nullable(),
  })
  .transform(({ id, status, source, genres, tags, studios }) => ({
    id,
    traits: {
      genres,
      tags: tags.flatMap(({ name, rank, category, isMediaSpoiler }): [string, number][] =>
        (rank ?? 0) >= MIN_RANK && !isMediaSpoiler && category !== "Sexual Content" ? [[name, rank ?? 0]] : []
      ),
      studios: (studios?.nodes ?? []).map((studio) => studio.id),
      source,
      isSettled: status === "FINISHED",
    } satisfies Traits,
  }));

export type ShowTraits = z.infer<typeof showTraitsSchema>;

const row = z.object({
  anilist_id: z.int(),
  fetched_at: z.int(),
  traits: json.pipe(traitsSchema.nullable()),
});

interface Known {
  /** Null if AniList doesn't have the show, or it is for adults. */
  traits: Traits | null;
  fetchedAt: number;
}

export class TraitStore {
  /** Read from the database once it is needed. */
  private known?: Map<number, Known>;
  private wanted: readonly number[] = [];
  private isRunning = false;
  private failure?: { message: string; retryAt: number };
  private readonly stopped = new AbortController();

  /** @param isOn Asked before every request, so that turning it off ends them. */
  constructor(
    private readonly anilist: Pick<AniList, "getTraits">,
    private readonly db: Database,
    private readonly isOn: () => boolean,
    private readonly pauseMs = PAUSE_MS
  ) {}

  /** End what runs in the background. Call this before the database is closed. */
  stop(): void {
    this.stopped.abort();
  }

  /** @returns Null if AniList doesn't have the show, and undefined if it is not known yet. */
  get(id: number): Traits | null | undefined {
    return this.load().get(id)?.traits;
  }

  /** Why the last lookup failed. */
  get problem(): string | undefined {
    return this.failure?.message;
  }

  /**
   * Look up in the background what is not known or old, the first ones first. It
   * replaces what was wanted before. Everything else that needs AniList goes
   * first, as with the lookups for the block list.
   */
  want(ids: readonly number[]): void {
    this.wanted = ids;
    if (this.isRunning || this.stopped.signal.aborted) return;
    if (Date.now() < (this.failure?.retryAt ?? 0)) return;
    this.isRunning = true;
    void this.lookUp();
  }

  /** Never rejects, because nobody waits for it. */
  private async lookUp(): Promise<void> {
    const { signal } = this.stopped;
    try {
      for (let ids = this.next(); ids.length > 0; ids = this.next()) {
        const found = await this.anilist.getTraits(ids, { signal, priority: new Priority("low") });
        // The database may be closed now.
        if (signal.aborted) return;
        this.store(ids, new Map(found.map(({ id, traits }) => [id, traits])));
        this.failure = undefined;
        await sleep(this.pauseMs, undefined, { signal, ref: false });
      }
    } catch (error) {
      if (signal.aborted) return;
      const isKnown = error instanceof UpstreamError;
      if (!isKnown) console.error(`Looking up shows for the suggestions failed: ${describeUnexpected(error)}`);
      const message = isKnown ? error.message : "Something unexpected went wrong. The log has the details.";
      this.failure = { message, retryAt: Date.now() + RETRY_MS };
    } finally {
      this.isRunning = false;
    }
  }

  /** What to ask for with one request: what is not known, and only then what is old. */
  private next(): number[] {
    if (!this.isOn()) return [];
    const known = this.load();
    const missing = this.wanted.filter((id) => !known.has(id));
    if (missing.length > 0) return missing.slice(0, PER_PAGE);
    const now = Date.now();
    const isOld = ({ traits, fetchedAt }: Known) =>
      // The clock may have been set back since.
      Math.abs(now - fetchedAt) >= (traits?.isSettled ? REFRESH_MS : UNSETTLED_REFRESH_MS);
    return this.wanted
      .filter((id) => {
        const one = known.get(id);
        return one !== undefined && isOld(one);
      })
      .slice(0, PER_PAGE);
  }

  private store(ids: number[], found: ReadonlyMap<number, Traits>): void {
    const fetchedAt = Date.now();
    const known = this.load();
    for (const id of ids) known.set(id, { traits: found.get(id) ?? null, fetchedAt });
    // Without the database, they are known until the server stops.
    cacheWritesOf(this.db).run(() => {
      const insert = this.db.prepare("INSERT OR REPLACE INTO show_traits (anilist_id, traits, fetched_at) VALUES (?, ?, ?)");
      for (const id of ids) insert.run(id, JSON.stringify(found.get(id) ?? null), fetchedAt);
      this.db.prepare("DELETE FROM show_traits WHERE fetched_at < ?").run(fetchedAt - LIFETIME_MS);
    });
  }

  private load(): Map<number, Known> {
    if (this.known) return this.known;
    let rows: unknown[] = [];
    try {
      rows = access(() => this.db.prepare("SELECT * FROM show_traits").all());
    } catch (error) {
      if (!(error instanceof StorageError)) throw error;
      cacheWritesOf(this.db).reportUnreadable(error);
    }
    this.known = new Map(
      rows.flatMap((one) => {
        const { data } = row.safeParse(one);
        return data ? [[data.anilist_id, { traits: data.traits, fetchedAt: data.fetched_at }] as const] : [];
      })
    );
    return this.known;
  }
}
