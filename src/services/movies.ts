// Finds out what a movie is on TMDB. Its ids from the community mapping are
// compared with what TheTVDB has under the same id. What that doesn't settle is
// looked up on TMDB by way of Radarr, if it is set up, since that needs no key.
import { UpstreamError } from "../errors";
import type {
  AnichartMedia,
  CachedMatch,
  MatchCandidate,
  MatchTarget,
  RadarrMovie,
  TVDBMovie,
} from "../models";
import { movieQueries, scoreMovie } from "./movieScoring";
import { rankCandidates } from "./scoring";
import { compareTitles } from "./titles";

const CONFIRMED = 95;
/** It is probably right, but only the mapping says so. */
const UNCONFIRMED = 80;
/** The title and the date agree, so other titles won't find anything better. */
const GOOD_ENOUGH = 85;
const MAX_CANDIDATES = 5;

const MAPPED = "The community mapping links this movie to TMDB.";

const NOT_MAPPED: CachedMatch = {
  result: null,
  method: "none",
  confidence: 0,
  reasons: ["The community mapping has no TMDB id for this movie yet."],
  candidates: [],
};

/** Where movies are looked up. */
export interface MovieSources {
  /** Asks TheTVDB for the movies with a TMDB id. */
  find: (tmdbId: number) => Promise<TVDBMovie[]>;
  /** Asks TheTVDB for the English name of a movie, by its own id and that of TMDB. */
  nameInEnglish: (movieId: number, tmdbId: number) => Promise<string | undefined>;
  /** Asks TMDB, by way of Radarr. Undefined if Radarr is not set up. */
  radarr?: {
    get: (tmdbId: number) => Promise<RadarrMovie | undefined>;
    search: (title: string) => Promise<RadarrMovie[]>;
  };
}

interface Outcome {
  match: CachedMatch;
  /** Whether everything that was needed could be asked. */
  isChecked: boolean;
}

/**
 * @throws UpstreamError if the mapping doesn't have the movie, and Radarr can't
 * be asked about it.
 */
export async function matchMovie(
  show: AnichartMedia,
  tmdbIds: number[],
  { radarr, ...tvdb }: MovieSources
): Promise<Outcome> {
  const mapped = tmdbIds.length > 0 ? await matchMapped(show, tmdbIds, tvdb) : undefined;
  if (!radarr) return mapped ?? { match: NOT_MAPPED, isChecked: true };
  if (!mapped) return { match: await searchMovie(show, radarr.search), isChecked: true };
  if (mapped.match.confidence >= CONFIRMED) return mapped;
  try {
    return { match: await confirmMapped(show, mapped.match, radarr), isChecked: true };
  } catch (error) {
    if (!(error instanceof UpstreamError)) throw error;
    // The mapping is probably right, so that is still the answer.
    return { ...mapped, isChecked: false };
  }
}

async function searchMovie(
  show: AnichartMedia,
  search: (title: string) => Promise<RadarrMovie[]>
): Promise<CachedMatch> {
  const found = new Map<number, MatchCandidate>();
  for (const query of movieQueries(show)) {
    for (const movie of await search(query)) found.set(movie.tmdbId, scoreMovie(show, movie));
    if ([...found.values()].some(({ confidence }) => confidence >= GOOD_ENOUGH)) break;
  }
  const candidates = rankCandidates([...found.values()]).slice(0, MAX_CANDIDATES);
  const best = candidates.at(0);
  return {
    result: best?.target ?? null,
    method: "search",
    confidence: best?.confidence ?? 0,
    reasons: best?.reasons ?? ["Nothing similar was found on TMDB."],
    candidates,
  };
}

/** Compare what the mapping has with TMDB, and look for others if it doesn't fit. */
async function confirmMapped(
  show: AnichartMedia,
  mapped: CachedMatch,
  { get, search }: NonNullable<MovieSources["radarr"]>
): Promise<CachedMatch> {
  const checked = await Promise.all(
    mapped.candidates.map(async (one) => {
      const movie = one.target.kind === "movie" ? await get(one.target.tmdbId) : undefined;
      // The mapping has ids that TMDB has deleted.
      if (!movie) return [];
      const scored = scoreMovie(show, movie, { isMapped: true });
      const isConfirmed = scored.confidence >= GOOD_ENOUGH;
      return [
        {
          ...scored,
          confidence: isConfirmed ? CONFIRMED : UNCONFIRMED,
          reasons: [MAPPED, ...(isConfirmed ? [] : ["TMDB does not confirm it."]), ...scored.reasons],
        },
      ];
    })
  );
  const own = rankCandidates(checked.flat());
  const best = own.at(0);
  if (best && best.confidence >= CONFIRMED) return { ...mapped, ...toResult(best), candidates: own };

  const other = await searchMovie(show, search);
  if (!best) return other;
  const others = other.candidates
    .filter(({ target }) => !own.some((one) => isSameMovie(one.target, target)))
    // Two sources that disagree are no reason to be certain.
    .map((one) => ({ ...one, confidence: Math.min(one.confidence, UNCONFIRMED) }));
  return {
    ...mapped,
    ...toResult(best),
    candidates: [...own, ...others].slice(0, MAX_CANDIDATES),
  };
}

const toResult = ({ target, confidence, reasons }: MatchCandidate) => ({
  result: target,
  confidence,
  reasons,
});

function isSameMovie(a: MatchTarget, b: MatchTarget): boolean {
  return a.kind === "movie" && b.kind === "movie" && a.tmdbId === b.tmdbId;
}

/** Compare the ids of the mapping with what TheTVDB has under them. */
async function matchMapped(
  show: AnichartMedia,
  tmdbIds: number[],
  { find, nameInEnglish }: Omit<MovieSources, "radarr">
): Promise<Outcome> {
  const ids = tmdbIds.slice(0, MAX_CANDIDATES);
  let isChecked = true;
  const candidates = await Promise.all(
    ids.map(async (tmdbId) => {
      let movies: TVDBMovie[];
      try {
        movies = await find(tmdbId);
      } catch (error) {
        if (!(error instanceof UpstreamError)) throw error;
        isChecked = false;
        return candidate(show, tmdbId, UNCONFIRMED, `It could not be checked: ${error.message}`);
      }
      const compared = compareMovie(show, tmdbId, movies);
      try {
        return { ...compared, title: (await titleOf(show, tmdbId, movies, nameInEnglish)) ?? compared.title };
      } catch (error) {
        if (!(error instanceof UpstreamError)) throw error;
        // Only the name is missing, so it is asked for again the next time.
        isChecked = false;
        return compared;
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

const ENGLISH = "eng";
const NOT_LATIN = /[^\p{Script=Latin}\P{L}]/u;

/**
 * What TheTVDB calls the movie that fits best: in English if it knows that. The
 * reply about a TMDB id only says whether there is an English name, so it takes
 * another request, unless the name is the English title of the show.
 */
export async function titleOf(
  show: AnichartMedia,
  tmdbId: number,
  movies: TVDBMovie[],
  nameInEnglish: MovieSources["nameInEnglish"]
): Promise<string | undefined> {
  const best = compareMovies(show, movies).at(0);
  if (!best) return undefined;
  const { movie, name } = best;
  const { english } = show.title;
  if (name && english && !NOT_LATIN.test(name) && compareTitles(english, name).score === 1) return name;
  const translated =
    movie.id && movie.nameTranslations?.includes(ENGLISH) ? await nameInEnglish(movie.id, tmdbId) : undefined;
  return translated ?? movie.aliases.find(({ language }) => language === ENGLISH)?.name ?? name;
}

/** The movies that TheTVDB has for one TMDB id, the one that fits the show best first. */
function compareMovies(show: AnichartMedia, movies: TVDBMovie[]) {
  const titles = [show.title.english, show.title.romaji, show.title.native, ...show.synonyms];
  return movies
    .map((movie) => {
      const aliases = movie.aliases.filter(({ language }) => language === ENGLISH);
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
      return { movie, name: same ?? names.at(0), year, isSame: same !== undefined, isNear };
    })
    .sort((a, b) => Number(b.isSame) - Number(a.isSame) || Number(b.isNear) - Number(a.isNear));
}

/** See whether TheTVDB has a movie with this title and year for the TMDB id. */
function compareMovie(show: AnichartMedia, tmdbId: number, movies: TVDBMovie[]): MatchCandidate {
  const best = compareMovies(show, movies).at(0);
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
