// Finds out what a movie is on TMDB. Without a key for TMDB, its ids from the
// community mapping are compared with what TheTVDB has under the same id.
import { UpstreamError } from "../errors";
import type { AnichartMedia, CachedMatch, MatchCandidate, TVDBMovie } from "../models";
import { compareTitles } from "./titles";

const CONFIRMED = 95;
/** It is probably right, but only the mapping says so. */
const UNCONFIRMED = 80;
const MAX_CANDIDATES = 5;

const MAPPED = "The community mapping links this movie to TMDB.";

const NOT_MAPPED: CachedMatch = {
  result: null,
  method: "none",
  confidence: 0,
  reasons: ["The community mapping has no TMDB id for this movie yet."],
  candidates: [],
};

/**
 * @param find Asks TheTVDB for the movies with a TMDB id.
 * @returns The match, and whether TheTVDB has been asked about it.
 */
export async function matchMovie(
  show: AnichartMedia,
  tmdbIds: number[],
  find: (tmdbId: number) => Promise<TVDBMovie[]>
): Promise<{ match: CachedMatch; isChecked: boolean }> {
  if (tmdbIds.length === 0) return { match: NOT_MAPPED, isChecked: true };
  const ids = tmdbIds.slice(0, MAX_CANDIDATES);
  let isChecked = true;
  const candidates = await Promise.all(
    ids.map(async (tmdbId) => {
      try {
        return compareMovie(show, tmdbId, await find(tmdbId));
      } catch (error) {
        if (!(error instanceof UpstreamError)) throw error;
        isChecked = false;
        return candidate(show, tmdbId, UNCONFIRMED, `It could not be checked: ${error.message}`);
      }
    })
  );
  const ranked = candidates
    .map((one) =>
      ids.length === 1
        ? one
        : {
            ...one,
            confidence: Math.min(one.confidence, UNCONFIRMED),
            reasons: [...one.reasons, `The mapping has ${tmdbIds.length} movies for this one.`],
          }
    )
    .sort((a, b) => b.confidence - a.confidence);
  const [best] = ranked;
  return {
    match: {
      result: best.target,
      method: "mapping",
      confidence: best.confidence,
      reasons: best.reasons,
      candidates: ranked,
    },
    isChecked,
  };
}

/** See whether TheTVDB has a movie with this title and year for the TMDB id. */
export function compareMovie(show: AnichartMedia, tmdbId: number, movies: TVDBMovie[]): MatchCandidate {
  const titles = [show.title.english, show.title.romaji, show.title.native, ...show.synonyms];
  const compared = movies
    .map((movie) => {
      const aliases = movie.aliases.filter(({ language }) => language === "eng");
      const names = [...aliases, { name: movie.name }, ...movie.aliases].flatMap(
        ({ name }) => name || []
      );
      const same = titles
        .flatMap((title) => names.find((name) => title && compareTitles(title, name).score === 1) ?? [])
        .at(0);
      const year = Number(movie.year) || undefined;
      const ownYear = show.startDate?.year ?? undefined;
      // Movies come to other countries later, and a festival can be earlier.
      const isNear = year !== undefined && ownYear !== undefined && Math.abs(year - ownYear) <= 1;
      return { name: same ?? names.at(0), year, isSame: same !== undefined, isNear };
    })
    .sort((a, b) => Number(b.isSame) - Number(a.isSame) || Number(b.isNear) - Number(a.isNear));
  const best = compared.at(0);
  if (!best) {
    return candidate(show, tmdbId, UNCONFIRMED, "It is not confirmed: TheTVDB does not know this TMDB id.");
  }

  const { name, year, isSame, isNear } = best;
  const known = { name, year };
  const described = `"${name ?? "a movie without a name"}"${year ? ` (${year})` : ""}`;
  if (isSame && isNear) {
    return candidate(show, tmdbId, CONFIRMED, `TheTVDB confirms it: it has ${described} for this id.`, known);
  }
  const problem = !isSame
    ? `has another title for this id, ${described}`
    : year === undefined
      ? `does not say when ${described} is from`
      : `has this id for one from another year, ${described}`;
  return candidate(show, tmdbId, UNCONFIRMED, `It is not confirmed: TheTVDB ${problem}.`, known);
}

function candidate(
  show: AnichartMedia,
  tmdbId: number,
  confidence: number,
  reason: string,
  { name, year }: { name?: string; year?: number } = {}
): MatchCandidate {
  const { english, romaji, native } = show.title;
  return {
    target: { kind: "movie", tmdbId },
    title: name ?? english ?? romaji ?? native ?? `TMDB ${tmdbId}`,
    year: year ?? null,
    confidence,
    reasons: [MAPPED, reason],
  };
}
