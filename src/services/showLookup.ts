import type { AnichartMedia } from "../models";
import type { AniList } from "./anichart";
import { Recent } from "./recent";
import type { KeyValueStore } from "./repositories";
import { findStoredShow } from "./seasonLists";
import { SharedWork } from "./sharedWork";

/** How long a show that AniList was asked about is used again. */
const LIFETIME_MS = 10 * 60 * 1000;
/** One that AniList doesn't have may be new, so not for long. */
const MISSING_LIFETIME_MS = 60 * 1000;
const MAX_SHOWS = 200;

/**
 * Finds a show by its id while spending as few of AniList's requests as
 * possible: the seasons that are stored come first, then the shows that were
 * looked up recently, and only then AniList is asked.
 */
export class ShowLookup {
  private readonly recent = new Recent<AnichartMedia>(LIFETIME_MS, MAX_SHOWS);
  private readonly missing = new Recent<undefined>(MISSING_LIFETIME_MS, MAX_SHOWS);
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
    if (known) return known.value;
    const stored = findStoredShow(this.kv, id);
    if (stored) return this.remember(stored);
    if (this.missing.get(id)) return undefined;
    const media = await this.loading.run(String(id), (shared) => this.anilist.getMedia(id, shared), signal);
    if (media) return this.remember(media);
    this.missing.set(id, undefined);
    return undefined;
  }

  private remember(media: AnichartMedia): AnichartMedia {
    this.recent.set(media.id, media);
    return media;
  }
}
