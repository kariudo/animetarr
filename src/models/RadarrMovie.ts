import { z } from "zod";

import { lenientList } from "./list";

const text = z.string().nullish().catch(null);

/**
 * A movie as Radarr describes it, whether it is in the library or not. What it
 * says comes from TMDB. Its other fields are left out.
 */
export const radarrMovieSchema = z.object({
  tmdbId: z.int().positive(),
  title: z.string(),
  originalTitle: text,
  overview: text,
  alternateTitles: lenientList(z.object({ title: z.string() })),
  originalLanguage: z.object({ name: z.string() }).nullish().catch(null),
  /** 0 if it is not known. */
  year: z.number().nullish().catch(null),
  /** The first dates of each kind, wherever that was. */
  inCinemas: text,
  digitalRelease: text,
  physicalRelease: text,
  /** Such as "announced", "inCinemas" or "released". */
  status: text,
  genres: lenientList(z.string()),
  /** In minutes. 0 if it is not known. */
  runtime: z.number().nullish().catch(null),
  /** The address of the poster at TMDB. */
  remotePoster: text,
  titleSlug: text,
  images: z.array(z.unknown()).nullish().catch(null),
});

export type RadarrMovie = z.infer<typeof radarrMovieSchema>;

/** A movie in the library. */
export const radarrLibraryMovieSchema = z.object({
  tmdbId: z.number(),
  title: z.string(),
  monitored: z.boolean(),
  hasFile: z.boolean().nullish().catch(null),
  /** Whether it is as far released as its minimum availability asks for. */
  isAvailable: z.boolean().nullish().catch(null),
});

export type RadarrLibraryMovie = z.infer<typeof radarrLibraryMovieSchema>;

/** The answer to adding a movie. */
export interface MovieAdded {
  /**
   * - `added`: it is new in Radarr, which searches for it now.
   * - `waiting`: it is new in Radarr, which looks for it once it is released.
   * - `unchanged`: it was there already. Nothing was changed.
   */
  outcome: "added" | "waiting" | "unchanged";
  tmdbId: number;
  title: string;
  /** Whether Radarr was asked to search for it now. */
  searching: boolean;
  /** What happened, for the user. */
  message: string;
}
