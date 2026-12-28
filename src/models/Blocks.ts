// The answers of the block list's API (see controllers/blocks.ts), for the UI too.
import type { Season } from "./Season.enum";

/** What keeps a show out of sight. */
export interface BlockedBy {
  /** The id of the entry in the block list. */
  id: number;
  /** The name of the entry. */
  name: string;
  /** Why the entry covers this show, as a sentence for the user. */
  reason: string;
}

/**
 * How far AniList has been asked what belongs to a franchise. While it is
 * `looking-up`, or if that failed, only a part of it may be blocked.
 */
export type FranchiseLookup =
  | { status: "complete"; /** An ISO date. */ checkedAt: string }
  | { status: "looking-up" }
  | { status: "error"; message: string };

/** A franchise that the user never wants to see. */
export interface BlockEntry {
  /** The AniList id of the show that it starts from. */
  id: number;
  name: string;
  /** An ISO date. */
  createdAt: string;
  lookup: FranchiseLookup;
  /** How many shows are known to belong to it, without the exceptions. */
  showCount: number;
  /** Shows of it that are listed all the same. */
  exceptions: { anilistId: number; title: string }[];
}

/** GET /blocks */
export interface BlockList {
  /** The oldest first. */
  entries: BlockEntry[];
}

/** POST /blocks. It answers with the entry. */
export interface AddBlockRequest {
  anilistId: number;
  /** What to call the franchise. By default the title of the show. */
  name?: string;
}

export interface CoveredShow {
  anilistId: number;
  title: string;
  /** AniList's, such as "TV" or "MOVIE". Null if it is not known. */
  format: string | null;
  reason: string;
  /** It is an exception, so it is not blocked. */
  isException: boolean;
}

/** GET /blocks/preview: what an entry that starts from a show covers. */
export interface BlockPreview {
  anilistId: number;
  /** The name that the entry would get. */
  name: string;
  /** Ask again while it is `looking-up`: `shows` grows until it is complete. */
  lookup: FranchiseLookup;
  /** The entry that covers the show already, if there is one. */
  blockedBy: BlockedBy | null;
  /** Everything known to belong to it, whenever it came out. */
  shows: CoveredShow[];
  /** What it covers of one season, if that was asked for. */
  inSeason: { year: number; season: Season; shows: CoveredShow[] } | null;
}
