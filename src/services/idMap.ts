// The community mapping of AniList ids to TheTVDB and TMDB, maintained at
// https://github.com/Fribb/anime-lists under the Open Database License (ODbL).
import { setImmediate as nextTurn } from "node:timers/promises";
import { z } from "zod";

import { describeUnexpected, UpstreamError } from "../errors";
import { StorageError } from "./db";
import type { KeyValueStore } from "./repositories";
import { UpstreamClient, type UpstreamOptions } from "./upstream";

const KEY = "id-map:1";
const REFRESH_MS = 24 * 60 * 60 * 1000;
const RETRY_MS = 60 * 60 * 1000;
/**
 * It has about 8,000 useful entries. Far fewer means that something went wrong
 * where it is made, so the copy from before is better.
 */
const MIN_ENTRIES = 1000;
/** How much of the last good copy a new one must have. */
const MIN_SHARE = 0.8;
/** Entries that are checked before other work gets a turn. */
const CHUNK = 1000;

const id = z.int().positive();

/** What the mapping knows about one AniList entry. */
const entrySchema = z.object({
  tvdbId: id.optional(),
  /** Missing if the show spans several seasons, or if it is not known. */
  season: z.int().min(0).optional(),
  /** Movies on TMDB. More than one if the entry has several parts. */
  tmdbMovieIds: z.array(id).optional(),
});

export type MappedIds = z.infer<typeof entrySchema>;

/** An entry as the mapping has it. Most have no AniList id or no TheTVDB id. */
const sourceEntrySchema = z.object({
  anilist_id: id.optional(),
  tvdb_id: id.optional(),
  season: z.object({ tvdb: z.int().min(0).optional() }).optional(),
  themoviedb_id: z.object({ movie: z.array(id).optional() }).optional(),
});

const storedSchema = z.object({
  etag: z.string().optional(),
  entries: z.array(z.tuple([id, entrySchema])),
});

type Stored = z.infer<typeof storedSchema>;

export class IdMap {
  private readonly client: UpstreamClient;
  private entries = new Map<number, MappedIds>();
  private etag?: string;
  private firstRefresh?: Promise<void>;
  private timer?: NodeJS.Timeout;
  private readonly stopped = new AbortController();

  constructor(
    private readonly kv: KeyValueStore,
    options: Partial<UpstreamOptions> = {}
  ) {
    this.client = new UpstreamClient({
      service: "GitHub",
      baseUrl: "https://raw.githubusercontent.com/Fribb/anime-lists/master",
      timeoutMs: 60_000,
      ...options,
    });
  }

  /** Use the stored copy, and keep it up to date in the background. */
  start(): void {
    const stored = this.tolerate(() => this.kv.get(KEY, storedSchema));
    if (stored) this.use(stored);
    this.firstRefresh = this.keepFresh();
  }

  stop(): void {
    this.stopped.abort();
    clearTimeout(this.timer);
  }

  /**
   * Wait for the first download, if there is no stored copy, but not for long:
   * matching works without the mapping, only with more requests.
   */
  async ready(maxWaitMs = 10_000): Promise<void> {
    if (this.entries.size > 0 || !this.firstRefresh) return;
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, maxWaitMs);
    });
    await Promise.race([this.firstRefresh, timeout]);
    clearTimeout(timer);
  }

  get(anilistId: number): MappedIds | undefined {
    return this.entries.get(anilistId);
  }

  /** Everything it knows, by AniList id. */
  getAll(): ReadonlyMap<number, MappedIds> {
    return this.entries;
  }

  get size(): number {
    return this.entries.size;
  }

  private async keepFresh(): Promise<void> {
    let isFresh = false;
    try {
      await this.refresh();
      isFresh = true;
    } catch (error) {
      if (this.stopped.signal.aborted) return;
      const reason = error instanceof UpstreamError ? error.message : describeUnexpected(error);
      console.warn(
        `Could not update the id mapping: ${reason} ` +
          (this.size > 0 ? "Using the copy from before." : "Matching by title until it works.")
      );
    }
    if (this.stopped.signal.aborted) return;
    this.timer = setTimeout(() => void this.keepFresh(), isFresh ? REFRESH_MS : RETRY_MS);
    this.timer.unref();
  }

  /** @throws UpstreamError if there is no usable new copy. */
  async refresh(): Promise<void> {
    const reply = await this.client.requestIfChanged(
      "/anime-list-full.json",
      this.size > 0 ? this.etag : undefined,
      this.stopped.signal
    );
    if (!reply) return;

    const entries = await this.read(this.client.parse(z.array(z.unknown()), reply.body));
    if (entries.length < Math.max(MIN_ENTRIES, this.size * MIN_SHARE)) {
      throw new UpstreamError(
        "GitHub",
        "invalid-response",
        `The new copy has only ${entries.length} usable entries.`
      );
    }
    const stored = { etag: reply.etag, entries };
    this.use(stored);
    this.kv.setIfPossible(KEY, stored);
    console.log(`Updated the id mapping: ${this.size} AniList entries.`);
  }

  private async read(items: unknown[]): Promise<Stored["entries"]> {
    const entries: Stored["entries"] = [];
    let skipped = 0;
    for (const [index, item] of items.entries()) {
      if (index % CHUNK === CHUNK - 1) await nextTurn();
      const { data } = sourceEntrySchema.safeParse(item);
      if (!data) {
        skipped++;
        continue;
      }
      const { anilist_id, tvdb_id, season, themoviedb_id } = data;
      const tmdbMovieIds = themoviedb_id?.movie;
      if (anilist_id === undefined || (tvdb_id === undefined && !tmdbMovieIds?.length)) continue;
      entries.push([
        anilist_id,
        // Undefined ones are left out when it is stored.
        { tvdbId: tvdb_id, season: tvdb_id ? season?.tvdb : undefined, tmdbMovieIds },
      ]);
    }
    if (skipped > 0) console.warn(`Skipped ${skipped} entries of the id mapping that are not valid.`);
    return entries;
  }

  private use({ etag, entries }: Stored): void {
    this.entries = new Map(entries);
    this.etag = etag;
  }

  /** The mapping can be downloaded again, so a failing database is no problem. */
  private tolerate<T>(work: () => T): T | undefined {
    try {
      return work();
    } catch (error) {
      if (!(error instanceof StorageError)) throw error;
      console.warn(`Continuing without storing the id mapping. ${error.message}`);
      return undefined;
    }
  }
}
