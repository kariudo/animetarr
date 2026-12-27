import { z } from "zod";

const id = z.int().positive();

/** What an AniList entry is on TheTVDB (a series) or TMDB (a movie). */
export const matchTargetSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("series"),
    tvdbId: id,
    /** Null if it is unknown. Season 0 holds the specials. */
    season: z.int().min(0).nullable(),
  }),
  z.object({ kind: z.literal("movie"), tmdbId: id }),
]);

export type MatchTarget = z.infer<typeof matchTargetSchema>;

/** What the user had decided before hiding an entry, which showing it again restores. */
export type PreviousDecision =
  | { state: "matched"; target: MatchTarget }
  | { state: "not-listed" };

/** What the user decided about an AniList entry. */
export type MatchDecision =
  | { state: "matched"; target: MatchTarget }
  | { state: "not-listed"; kind: MatchTarget["kind"] }
  | {
      state: "hidden";
      kind: MatchTarget["kind"];
      previous?: PreviousDecision;
    };

export type MatchOverride = MatchDecision & {
  anilistId: number;
  /** In milliseconds since 1970. */
  updatedAt: number;
};

const confidence = z.number().min(0).max(100);
const reasons = z.array(z.string());

/** Something that an AniList entry may be, for the user to choose from. */
export const matchCandidateSchema = z.object({
  target: matchTargetSchema,
  /** Its name on TheTVDB or TMDB. */
  title: z.string(),
  /** The year in which it started. */
  year: z.int().nullable(),
  confidence,
  /** Short sentences for the user, the most important one first. */
  reasons,
});

export type MatchCandidate = z.infer<typeof matchCandidateSchema>;

/**
 * How a match was found: by the user, in the community mapping, through a
 * show that it belongs to, or by searching. With `none` it was not looked for,
 * because it can't be found: music, or a movie that the mapping doesn't have.
 */
export const matchMethodSchema = z.enum(["override", "mapping", "relation", "search", "none"]);

export type MatchMethod = z.infer<typeof matchMethodSchema>;

/** The outcome of matching an AniList entry automatically. */
export const cachedMatchSchema = z.object({
  /** Null if nothing was found, which is worth remembering too. */
  result: matchTargetSchema.nullable(),
  method: matchMethodSchema,
  confidence,
  reasons,
  /** The best ones first, including the result. */
  candidates: z.array(matchCandidateSchema),
});

export type CachedMatch = z.infer<typeof cachedMatchSchema>;
