// How well the shows of a season fit what is in the library.

/** Only there while suggestions are turned on, and not for every show: see docs/api.md. */
export interface Suggestion {
  /**
   * From 0 to 100. 50 is a show that has nothing to do with the library and is
   * neither closer to it nor further from it than most.
   */
  score: number;
  /** Up to three short texts for the user, the most important one first. Can be empty. */
  reasons: string[];
  /** The user said "not for me". It is still listed, but not to be suggested. */
  isDismissed: boolean;
}

/** What the suggestions of a season are based on, or why there are none. */
export type SuggestionState =
  /** `libraryCount`: how many anime of the library they are based on. */
  | { status: "ready"; libraryCount: number }
  /**
   * AniList is still asked about some shows, in the background. Until enough is
   * known no show has a suggestion, and then they can still change. `known` of
   * `total` shows are done.
   */
  | {
      status: "preparing";
      libraryCount: number;
      known: number;
      total: number;
      /**
       * Why it takes longer, as a sentence for the user. It is tried again when a
       * season is loaded, 5 minutes later at the earliest.
       */
      problem?: string;
    }
  /** The library has too few anime to tell. */
  | { status: "not-enough"; libraryCount: number; needed: number }
  /** It is not known what is in the library. */
  | { status: "unavailable"; message: string };
