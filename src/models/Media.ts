// A show as the API returns it. See Season.ts about changing it.
import type { AnichartMedia } from "./AnichartMedia";

/**
 * - `series`: on TV.
 * - `web-series`: only on the web, which AniList calls an ONA.
 * - `ova`: sold on discs.
 * - `short`: anything but a movie with episodes of less than 15 minutes.
 * - `music`: a music video, which is hidden unless asked for.
 * - `unknown`: announced, but not as what.
 */
export const CATEGORIES = [
  "series",
  "web-series",
  "ova",
  "movie",
  "short",
  "special",
  "music",
  "unknown",
] as const;

export type Category = (typeof CATEGORIES)[number];

/**
 * - `sequel`: it continues another anime.
 * - `spin-off`: it belongs to another anime, as most OVAs and specials do.
 * - `new`: neither, as far as AniList knows.
 */
export type Continuity = "new" | "sequel" | "spin-off";

type Relations = NonNullable<AnichartMedia["relations"]>;

export type Media = Omit<
  AnichartMedia,
  "description" | "relations" | "isAdult" | "hashtag" | "rankings" | "airingSchedule"
> & {
  category: Category;
  continuity: Continuity;
  /** Without any HTML. It is still to be shown as text. */
  description: string | null;
  /** Only other anime, not the manga or novel that it is based on. */
  relations: Relations;
};
