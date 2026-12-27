// The API's answers. These types are meant to be shared with the UI, so new
// fields and new values of `status` and `method` may be added, but the existing
// ones keep their meaning.
import type { AnichartMedia } from "./AnichartMedia";
import type { MatchCandidate, MatchMethod, MatchTarget, PreviousDecision } from "./Match";
import type { Season } from "./Season.enum";

interface MatchDetails {
  /** From 0 to 100. */
  confidence: number;
  method: MatchMethod;
  /** Short sentences for the user, the most important one first. */
  reasons: string[];
  /** Other possibilities as well as the match itself, the best ones first. */
  candidates: MatchCandidate[];
}

/** What a show is on TheTVDB or TMDB, and how sure that is. */
export type ShowMatch =
  /**
   * `needs-review`: the confidence is below the threshold, so it has to be
   * confirmed by the user before anything is added.
   */
  | (MatchDetails & {
      status: "matched" | "needs-review";
      target: MatchTarget;
      /** The name of the target, if it is known. */
      title: string | null;
    })
  /** Nothing was found, or the user said that it isn't listed or not wanted. */
  | (MatchDetails & { status: "unmatched" | "not-listed"; target: null })
  /** `restores` is what the user had decided before hiding it, if anything. */
  | (MatchDetails & { status: "hidden"; target: null; restores: PreviousDecision | null })
  /** It could not be looked up. That says nothing about whether it is listed. */
  | { status: "error"; target: null; message: string };

export interface ShowResult {
  /** The show as AniList describes it, which is what identifies it. */
  media: AnichartMedia;
  match: ShowMatch;
  /** Whether the target is in the library. Null if that is not known. */
  inLibrary: boolean | null;
}

/** Whether the library could be read. If not, every `inLibrary` is null. */
export type LibraryStatus = { status: "ok" } | { status: "error"; message: string };

export interface SeasonResult {
  year: number;
  season: Season;
  /** Matches with a lower confidence need to be reviewed. */
  matchThreshold: number;
  library: LibraryStatus;
  /** Every show of the season, also those without a match. */
  shows: ShowResult[];
}
