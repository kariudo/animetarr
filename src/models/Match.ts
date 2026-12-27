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

/** What the user decided about an AniList entry. */
export type MatchDecision =
  | { state: "matched"; target: MatchTarget }
  | { state: "not-listed" | "hidden"; kind: MatchTarget["kind"] };

export type MatchOverride = MatchDecision & {
  anilistId: number;
  /** In milliseconds since 1970. */
  updatedAt: number;
};

const confidence = z.number().min(0).max(100);

/** The outcome of matching an AniList entry automatically. */
export const cachedMatchSchema = z.object({
  /** Null if nothing was found, which is worth remembering too. */
  result: matchTargetSchema.nullable(),
  method: z.string().min(1),
  confidence,
  candidates: z.array(z.object({ target: matchTargetSchema, title: z.string(), confidence })),
});

export type CachedMatch = z.infer<typeof cachedMatchSchema>;
