// The answers of the corrections API (see controllers/matches.ts). Like those in
// Season.ts, these types are meant to be shared with the UI.
import { z } from "zod";

import type { MatchTarget } from "./Match";
import type { ShowMatch } from "./Season";

type SeriesTarget = Extract<MatchTarget, { kind: "series" }>;
type MovieTarget = Extract<MatchTarget, { kind: "movie" }>;

/** A series on TheTVDB, with what a person needs to recognise it. */
export interface PickerSeries {
  kind: "series";
  tvdbId: number;
  title: string;
  year: number | null;
  /** The address of a poster. */
  image: string | null;
  /** Such as "Continuing". */
  status: string | null;
  /** Its page on TheTVDB. */
  link: string;
  /** The seasons that it has, in the order that Sonarr uses. Null if not known. */
  seasons: number[] | null;
  /** Whether it is in the library. Null if that is not known. */
  inLibrary: boolean | null;
}

/** A series that the show may be, and what choosing it would save. */
export interface SeriesCandidate extends PickerSeries {
  /** The season is the suggested one, null if it is not known. */
  target: SeriesTarget;
  /** How well it fits the show, from 0 to 100. Null if that was not worked out. */
  confidence: number | null;
  reasons: string[];
}

/**
 * A movie on TMDB. Without Radarr there is no way to look it up, so then only
 * what the matcher knew about it is there.
 */
export interface PickerMovie {
  kind: "movie";
  tmdbId: number;
  title: string;
  year: number | null;
  /** The address of a poster on TMDB. */
  image: string | null;
  /** Such as "In cinemas". */
  status: string | null;
  /** Its page on TMDB. */
  link: string;
  /** Whether it is in Radarr. Null if that is not known. */
  inLibrary: boolean | null;
}

/** A movie that the show may be, and what choosing it would save. */
export interface MovieCandidate extends PickerMovie {
  target: MovieTarget;
  /** How well it fits the show, from 0 to 100. */
  confidence: number | null;
  reasons: string[];
}

/** Something that the show may be. Switch on `kind`. */
export type PickerCandidate = SeriesCandidate | MovieCandidate;

export interface CandidateSearch {
  /** What was searched for. */
  query: string;
  /**
   * A title, an id, the address of a page of TheTVDB or TMDB, or a number,
   * which may be either of the first two. For a movie, an id can be of either.
   */
  type: "text" | "id" | "url" | "number";
  results: PickerCandidate[];
  /** Why there are no results, or something to know about them. */
  message: string | null;
}

export type RestoredChoice =
  | {
      state: "matched";
      target: MatchTarget;
      /** What the target is, if it is a series. */
      series: PickerSeries | null;
      /** What the target is, if it is a movie. */
      movie: PickerMovie | null;
    }
  | { state: "not-listed" };

export interface CandidatesResult {
  anilistId: number;
  /** Movies have their match on TMDB. Searching for one by title needs Radarr. */
  kind: "series" | "movie";
  /** What the show is matched to now. Its `title` is filled in if the target is known. */
  current: ShowMatch;
  /** The series that `current` is matched to, if it is one. */
  currentSeries: PickerSeries | null;
  /** The movie that `current` is matched to, if it is one. */
  currentMovie: PickerMovie | null;
  /** What showing a hidden entry again brings back. */
  restores: RestoredChoice | null;
  /**
   * What the matcher itself found, the best first. Also given if the match was
   * chosen by the user, or if the entry is hidden or not listed.
   */
  candidates: PickerCandidate[];
  /** Null unless `q` was given. */
  search: CandidateSearch | null;
}

const id = z.int().min(1).max(2 ** 31 - 1);

/** The body of PUT /matches/:anilistId. */
export const matchChangeSchema = z.discriminatedUnion("state", [
  z.discriminatedUnion("kind", [
    z.strictObject({
      state: z.literal("matched"),
      kind: z.literal("series"),
      tvdbId: id,
      /** Required, so that not knowing is said explicitly: null. 0 is the specials. */
      season: z.int().min(0).max(999).nullable(),
    }),
    z.strictObject({ state: z.literal("matched"), kind: z.literal("movie"), tmdbId: id }),
  ]),
  /** Take back this match, unless something else was decided since. */
  z.discriminatedUnion("kind", [
    z.strictObject({
      state: z.literal("undo"),
      kind: z.literal("series"),
      tvdbId: id,
      season: z.int().min(0).max(999).nullable(),
      /** Only take back the season, and look for it again in this series. */
      keepSeries: z.boolean().optional(),
    }),
    z.strictObject({ state: z.literal("undo"), kind: z.literal("movie"), tmdbId: id }),
  ]),
  z.strictObject({ state: z.literal("not-listed") }),
  z.strictObject({ state: z.literal("hidden") }),
  /** Show a hidden entry again, with the match that it had before. */
  z.strictObject({ state: z.literal("unhide") }),
]);

export type MatchChange = z.infer<typeof matchChangeSchema>;
