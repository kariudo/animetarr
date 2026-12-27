import { z } from "zod";

import { type AnichartMedia, anichartMediaSchema } from "../models";
import type { AniList } from "./anichart";
import { StorageError } from "./db";
import type { KeyValueStore } from "./repositories";
import { SharedWork } from "./sharedWork";

/** How long a show that AniList was asked about is used again. */
const LIFETIME_MS = 10 * 60 * 1000;
const MAX_SHOWS = 200;
/** The prefix of the keys under which schedule.ts keeps the seasons. */
const SEASON_KEY = "anilist:";

/**
 * Finds a show by its id while spending as few of AniList's requests as
 * possible: the seasons that are stored come first, then the shows that were
 * looked up recently, and only then AniList is asked.
 */
export class ShowLookup {
  private readonly recent = new Map<number, { expires: number; media: AnichartMedia }>();
  private readonly loading = new SharedWork<AnichartMedia | undefined>();

  constructor(
    private readonly anilist: Pick<AniList, "getMedia">,
    private readonly kv: KeyValueStore
  ) {}

  /**
   * @returns The show, or undefined if AniList has no such show.
   * @throws UpstreamError if it is not known and AniList can't be asked.
   */
  async get(id: number, signal: AbortSignal): Promise<AnichartMedia | undefined> {
    const known = this.recent.get(id);
    if (known && known.expires > Date.now()) return known.media;
    const stored = this.fromSeasons(id);
    if (stored) return this.remember(stored);
    const media = await this.loading.run(String(id), (shared) => this.anilist.getMedia(id, shared), signal);
    return media && this.remember(media);
  }

  private fromSeasons(id: number): AnichartMedia | undefined {
    try {
      return this.kv
        .getAll(SEASON_KEY, z.array(anichartMediaSchema))
        .flat()
        .find((media) => media.id === id);
    } catch (error) {
      // AniList can be asked instead.
      if (!(error instanceof StorageError)) throw error;
      return undefined;
    }
  }

  private remember(media: AnichartMedia): AnichartMedia {
    const now = Date.now();
    this.recent.set(media.id, { expires: now + LIFETIME_MS, media });
    if (this.recent.size > MAX_SHOWS) {
      for (const [id, { expires }] of this.recent) if (expires <= now) this.recent.delete(id);
      const oldest = this.recent.keys().next();
      if (this.recent.size > MAX_SHOWS && !oldest.done) this.recent.delete(oldest.value);
    }
    return media;
  }
}
