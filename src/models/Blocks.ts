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
  | {
      status: "complete";
      /** An ISO date. */
      checkedAt: string;
      /** Why it could not be looked up again since then. New shows may be missing. */
      refreshError?: string;
    }
  | { status: "looking-up" }
  | { status: "error"; message: string };

/** A franchise that the user never wants to see. */
export interface BlockEntry {
  /** The AniList id of the show that it starts from. */
  id: number;
  /** What its titles have in common, once that is known, unless the user chose one. */
  name: string;
  hasOwnName: boolean;
  /** An ISO date. */
  createdAt: string;
  lookup: FranchiseLookup;
  /** How many shows are known to belong to it, without the exceptions. */
  showCount: number;
  /** Shows of it that are listed all the same. */
  exceptions: { anilistId: number; title: string }[];
  /**
   * The franchise that could be blocked instead, by posting it with `replaces`.
   * None if another entry covers it, or if the user has declined it.
   */
  wider: WiderFranchise;
}

/** GET /blocks */
export interface BlockList {
  /** The oldest first. */
  entries: BlockEntry[];
}

/** POST /blocks. It answers with the entry. */
export interface AddBlockRequest {
  anilistId: number;
  /** Only if the user chose one. By default it is what the titles have in common. */
  name?: string;
  /** The entry to remove in the same step. Its exceptions are kept in the new one. */
  replaces?: number;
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

/**
 * The franchise that the chosen show is only a part of, for a button such as
 * "Block all of Pokémon (134)". An entry that starts from the chosen show does
 * not cover it, so POST the `anilistId` that is given here.
 */
export type WiderFranchise =
  | {
      status: "complete";
      /** Null if there is none, or if the show belongs to several, like a crossover. */
      franchise: {
        anilistId: number;
        name: string;
        showCount: number;
        /** How many of them the chosen show's own franchise lacks. */
        moreCount: number;
      } | null;
    }
  | { status: "looking-up" }
  | { status: "error"; message: string };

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
  /** Ask again while it is `looking-up`. That starts after `lookup` is complete. */
  wider: WiderFranchise;
}
