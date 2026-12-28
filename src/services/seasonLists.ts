// The lists of AniList, kept so that opening a season again asks it nothing.
import { z } from "zod";

import { describeUnexpected, UpstreamError } from "../errors";
import { type AnichartMedia, anichartMediaSchema, Season } from "../models";
import type { AniList } from "./anichart";
import { StorageError } from "./db";
import { Priority } from "./rateLimiter";
import type { KeyValueStore } from "./repositories";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
/** How long a list is kept after it was last opened. */
const LIFETIME_MS = 90 * DAY_MS;
/** Those of about 30 seasons, which have up to three each. */
const MAX_LISTS = 90;
/** How long to wait after a list could not be renewed. */
const RETRY_MS = 15 * 60 * 1000;
/** Change the number when anichartMediaSchema needs more than before. */
const PREFIX = "anilist:3:";
const SEASONS = [Season.winter, Season.spring, Season.summer, Season.fall];

export type List = "season" | "music" | "continuing";

const storedSchema = z.object({
  /** In milliseconds since 1970. */
  fetchedAt: z.int(),
  shows: z.array(anichartMediaSchema),
});

export interface StoredList extends z.infer<typeof storedSchema> {
  /** Why it could not be renewed, although it is old. */
  refreshError?: string;
}

/**
 * Gives a stored list at once, however old it is. One that is old is renewed in
 * the background, after everything that somebody waits for, for the next time.
 */
export class SeasonLists {
  private readonly renewing = new Set<string>();
  private readonly failures = new Map<string, { message: string; retryAt: number }>();
  private readonly stopped = new AbortController();

  constructor(
    private readonly anilist: Pick<AniList, "getSeasonMedia" | "getMusic" | "getContinuingMedia">,
    private readonly kv: KeyValueStore
  ) {}

  /** End what runs in the background. Call this before the database is closed. */
  stop(): void {
    this.stopped.abort();
  }

  /** @throws UpstreamError if the list is not stored and AniList does not give it. */
  async get(list: List, year: number, season: Season, signal: AbortSignal): Promise<StoredList> {
    const key = `${PREFIX}${list}:${year}:${season}`;
    const load = (stop: AbortSignal, priority?: Priority) => this.load(list, year, season, stop, priority);
    const known = tolerate(() => this.kv.get(key, storedSchema));
    if (!known) return withoutPast(this.store(key, await load(signal)));

    this.kv.keep(key, LIFETIME_MS);
    // The clock may have been set back since.
    if (Math.abs(Date.now() - known.fetchedAt) >= freshnessOf(year, season, known.shows)) {
      void this.renew(key, known, () => load(this.stopped.signal, new Priority("low")));
    }
    return withoutPast({ ...known, refreshError: this.failures.get(key)?.message });
  }

  /** Never rejects, because nobody waits for it. */
  private async renew(
    key: string,
    known: StoredList,
    load: () => Promise<AnichartMedia[]>
  ): Promise<void> {
    if (this.stopped.signal.aborted || this.renewing.has(key)) return;
    if (Date.now() < (this.failures.get(key)?.retryAt ?? 0)) return;
    this.renewing.add(key);
    try {
      const shows = await load();
      // The database may be closed now.
      if (this.stopped.signal.aborted) return;
      if (shows.length === 0 && known.shows.length > 0) {
        this.failed(key, "AniList sent an empty list.");
        return;
      }
      this.store(key, shows);
      this.failures.delete(key);
    } catch (error) {
      if (this.stopped.signal.aborted) return;
      const isKnown = error instanceof UpstreamError;
      if (!isKnown) console.error(`Renewing a season failed: ${describeUnexpected(error)}`);
      this.failed(key, isKnown ? error.message : "Something unexpected went wrong. The log has the details.");
    } finally {
      this.renewing.delete(key);
    }
  }

  private failed(key: string, message: string): void {
    this.failures.set(key, { message, retryAt: Date.now() + RETRY_MS });
  }

  private store(key: string, shows: AnichartMedia[]): StoredList {
    const stored = { fetchedAt: Date.now(), shows };
    this.kv.cache(key, stored, LIFETIME_MS);
    this.kv.trim(PREFIX, MAX_LISTS);
    return stored;
  }

  private load(
    list: List,
    year: number,
    season: Season,
    signal: AbortSignal,
    priority?: Priority
  ): Promise<AnichartMedia[]> {
    switch (list) {
      case "season":
        return this.anilist.getSeasonMedia(year, season, signal, priority);
      case "music":
        return this.anilist.getMusic(year, season, signal, priority);
      case "continuing":
        return this.anilist.getContinuingMedia(year, season, signal, priority);
    }
  }
}

/** Find a show in the stored lists, in the newest one that has it. */
export function findStoredShow(kv: KeyValueStore, id: number): AnichartMedia | undefined {
  // The id comes first in a show, so only lists that can have it are read.
  const lists = tolerate(() => kv.getAll(PREFIX, storedSchema, `{"id":${id},`)) ?? [];
  for (const { shows } of lists) {
    const show = shows.find((one) => one.id === id);
    if (show) return show;
  }
  return undefined;
}

/** How long a list is used before it is renewed. The older a season, the less changes. */
function freshnessOf(year: number, season: Season, shows: AnichartMedia[]): number {
  // It may only have been empty by mistake.
  if (shows.length === 0) return HOUR_MS;
  const index = SEASONS.indexOf(season);
  const now = Date.now();
  const end = Date.UTC(year, index * 3 + 3, 1);
  if (end < now - 365 * DAY_MS) return 30 * DAY_MS;
  if (end < now) return 7 * DAY_MS;
  // This season and the next one, for which most is announced and changed.
  const isNear = Date.UTC(year, index * 3 - 3, 1) <= now;
  return isNear ? 12 * HOUR_MS : DAY_MS;
}

/** The next episode may have aired since the list was fetched, and is not the next one then. */
function withoutPast(list: StoredList): StoredList {
  const now = Date.now() / 1000;
  const shows = list.shows.map((show) =>
    show.nextAiringEpisode && show.nextAiringEpisode.airingAt <= now
      ? { ...show, nextAiringEpisode: null }
      : show
  );
  return { ...list, shows };
}

/** AniList can be asked again, so a failing database is no problem. */
function tolerate<T>(work: () => T): T | undefined {
  try {
    return work();
  } catch (error) {
    if (!(error instanceof StorageError)) throw error;
    console.warn(`Continuing without the stored seasons. ${error.message}`);
    return undefined;
  }
}
